//! ACLs for the machine-wide data dir, applied through handles.
//!
//! Before the service is installed, `%ProgramData%` lets ordinary users create
//! folders, so `PeerDesk` (or things inside it) may have been planted. The
//! rules: fail closed, never delete, never take ownership, and never act by
//! path on an object we have not vetted. Every object is opened with
//! `FILE_FLAG_OPEN_REPARSE_POINT` (a junction is opened, not followed), vetted
//! through that handle (owner, reparse flag, hard-link count — see
//! [`acl_policy::check_object`]) and its DACL is rewritten through the same
//! handle with `SetKernelObjectSecurity`, which touches that one object only
//! (no by-name propagation walk). A directory is locked before it is
//! enumerated, so it cannot gain non-admin entries while we walk it.
//!
//! Principals are well-known SIDs (SDDL `SY`, `BA`, `BU`), never names, so
//! localized Windows works.

use super::acl_policy::{self, ObjectFacts, OwnerKind};
use anyhow::{bail, Result};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows_sys::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_INVALID_OWNER,
    ERROR_SUCCESS, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    IsWellKnownSid, SetKernelObjectSecurity, WinBuiltinAdministratorsSid, WinLocalSystemSid,
    DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
    PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, UNPROTECTED_DACL_SECURITY_INFORMATION,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateDirectoryW, CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, READ_CONTROL, WRITE_DAC,
};

const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

/// Machine dir: owner Administrators, protected DACL, SYSTEM + Administrators
/// full control inherited by everything below.
const TOP_CREATE_SDDL: &str = "O:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
const TOP_CREATE_SDDL_NO_OWNER: &str = "D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
const TOP_DACL: &str = "D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
/// Children: no explicit ACEs, only what the machine dir passes down.
const CHILD_DIR_DACL: &str = "D:AI(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)";
const CHILD_FILE_DACL: &str = "D:AI(A;ID;FA;;;SY)(A;ID;FA;;;BA)";
/// status.json: the inherited grants plus Users read.
const STATUS_DACL: &str = "D:AI(A;;FR;;;BU)(A;ID;FA;;;SY)(A;ID;FA;;;BA)";

/// Create or adopt `dir` and lock it and everything below it down. Refuses
/// (error naming the path, nothing changed on that object) when the dir or
/// anything in it is a reparse point, is not owned by SYSTEM/Administrators,
/// or is a multiply-linked file. Run on install and on every service start,
/// before any config is read.
pub fn secure_machine_dir(dir: &Path) -> Result<()> {
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)?;
    }
    create_protected_dir(dir)?;
    let top = open_vetted(dir)?;
    if !top.facts.is_dir {
        bail!("{} is not a directory; delete it and run the installer again", dir.display());
    }
    set_dacl(&top, TOP_DACL, PROTECTED_DACL_SECURITY_INFORMATION)?;
    secure_children(dir)?;
    let status = dir.join("status.json");
    if std::fs::symlink_metadata(&status).is_ok() {
        make_status_readable(&status)?;
    }
    Ok(())
}

/// Let Users read the public status file (the rest of its DACL stays the
/// inherited SYSTEM + Administrators grants).
pub fn make_status_readable(file: &Path) -> Result<()> {
    let h = open_vetted(file)?;
    if h.facts.is_dir {
        bail!("{} is a directory; delete it and run the installer again", file.display());
    }
    set_dacl(&h, STATUS_DACL, UNPROTECTED_DACL_SECURITY_INFORMATION)
}

/// Every entry below an already-locked `dir`: vet, reset to inherit-only,
/// and for directories lock before descending.
fn secure_children(dir: &Path) -> Result<()> {
    let names: Vec<_> = std::fs::read_dir(dir)?
        .map(|e| e.map(|e| e.file_name()))
        .collect::<std::io::Result<_>>()?;
    for name in names {
        let path = dir.join(name);
        let h = open_vetted(&path)?;
        if h.facts.is_dir {
            set_dacl(&h, CHILD_DIR_DACL, UNPROTECTED_DACL_SECURITY_INFORMATION)?;
            drop(h);
            secure_children(&path)?;
        } else {
            set_dacl(&h, CHILD_FILE_DACL, UNPROTECTED_DACL_SECURITY_INFORMATION)?;
        }
    }
    Ok(())
}

struct Vetted {
    handle: HANDLE,
    path: std::path::PathBuf,
    facts: ObjectFacts,
}

impl Drop for Vetted {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.handle) };
    }
}

fn wide(s: &std::ffi::OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

/// Open `path` without following reparse points, gather its facts through the
/// handle and apply the policy. The returned handle carries WRITE_DAC.
fn open_vetted(path: &Path) -> Result<Vetted> {
    let w = wide(path.as_os_str());
    let handle = unsafe {
        CreateFileW(
            w.as_ptr(),
            READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        let err = std::io::Error::last_os_error();
        if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) {
            bail!("{}", acl_policy::inaccessible_message(path));
        }
        bail!("open {}: {err}", path.display());
    }
    let mut v = Vetted {
        handle,
        path: path.to_path_buf(),
        facts: ObjectFacts {
            owner: OwnerKind::Other,
            is_reparse: true,
            is_dir: false,
            links: u32::MAX,
        },
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
        bail!("query {}: {}", path.display(), std::io::Error::last_os_error());
    }
    v.facts.is_reparse = info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    v.facts.is_dir = info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
    v.facts.links = info.nNumberOfLinks;
    v.facts.owner = owner_of(handle, path)?;
    acl_policy::check_object(path, &v.facts).map_err(anyhow::Error::msg)?;
    Ok(v)
}

fn owner_of(handle: HANDLE, path: &Path) -> Result<OwnerKind> {
    let mut owner: PSID = std::ptr::null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let rc = unsafe {
        GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut sd,
        )
    };
    if rc != ERROR_SUCCESS {
        bail!(
            "read owner of {}: {}",
            path.display(),
            std::io::Error::from_raw_os_error(rc as i32)
        );
    }
    let kind = unsafe {
        if IsWellKnownSid(owner, WinLocalSystemSid) != 0 {
            OwnerKind::System
        } else if IsWellKnownSid(owner, WinBuiltinAdministratorsSid) != 0 {
            OwnerKind::Administrators
        } else {
            OwnerKind::Other
        }
    };
    unsafe { LocalFree(sd) };
    Ok(kind)
}

/// Self-relative security descriptor from SDDL, freed on drop.
struct Sd(PSECURITY_DESCRIPTOR);
impl Sd {
    fn from_sddl(sddl: &str) -> Result<Sd> {
        let s = wide(std::ffi::OsStr::new(sddl));
        let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                s.as_ptr(),
                SDDL_REVISION_1,
                &mut sd,
                std::ptr::null_mut(),
            )
        } == 0
        {
            bail!("SDDL {sddl}: {}", std::io::Error::last_os_error());
        }
        Ok(Sd(sd))
    }
}
impl Drop for Sd {
    fn drop(&mut self) {
        unsafe { LocalFree(self.0) };
    }
}

/// Replace the object's whole DACL through its handle (this object only).
fn set_dacl(v: &Vetted, sddl: &str, protection: u32) -> Result<()> {
    let sd = Sd::from_sddl(sddl)?;
    if unsafe { SetKernelObjectSecurity(v.handle, DACL_SECURITY_INFORMATION | protection, sd.0) }
        == 0
    {
        bail!("set DACL on {}: {}", v.path.display(), std::io::Error::last_os_error());
    }
    Ok(())
}

/// Create `dir` with the protected DACL in place from the first instant.
/// An existing object (dir, file or junction) is left alone for vetting.
fn create_protected_dir(dir: &Path) -> Result<()> {
    let w = wide(dir.as_os_str());
    for sddl in [TOP_CREATE_SDDL, TOP_CREATE_SDDL_NO_OWNER] {
        let sd = Sd::from_sddl(sddl)?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: 0,
        };
        if unsafe { CreateDirectoryW(w.as_ptr(), &sa) } != 0 {
            return Ok(());
        }
        let err = std::io::Error::last_os_error();
        match err.raw_os_error() {
            Some(e) if e == ERROR_ALREADY_EXISTS as i32 => return Ok(()),
            // The token cannot name Administrators as owner: use its default.
            Some(e) if e == ERROR_INVALID_OWNER as i32 => continue,
            _ => bail!("create {}: {err}", dir.display()),
        }
    }
    bail!("create {}: cannot set owner", dir.display())
}
