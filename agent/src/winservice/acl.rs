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

use super::acl_policy::{self, FileId, ObjectFacts, OwnerKind};
use anyhow::{bail, Result};
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows_sys::Win32::Foundation::{
    CloseHandle, LocalFree, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS, ERROR_INVALID_OWNER,
    ERROR_SHARING_VIOLATION, ERROR_SUCCESS, HANDLE, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    AclSizeInformation, GetAce, GetAclInformation, ACCESS_ALLOWED_ACE, ACL, ACL_SIZE_INFORMATION,
    INHERIT_ONLY_ACE, IsWellKnownSid, SetKernelObjectSecurity, WinBuiltinAdministratorsSid, WinLocalSystemSid,
    DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION,
    PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, UNPROTECTED_DACL_SECURITY_INFORMATION,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateDirectoryW, CreateFileW, GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES,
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

/// Open handle on the secured machine dir. While it is alive the dir cannot
/// be renamed or deleted (it was opened without FILE_SHARE_DELETE), so its
/// path keeps naming the vetted dir. Hold it across every use of the path
/// that matters (migration, config writes, service lifetime).
pub struct MachineDirGuard {
    _top: Vetted,
}

/// Create or adopt `dir` and lock it and everything below it down. Refuses
/// (error naming the path, nothing changed on that object) when the dir or
/// anything in it is a reparse point, is not owned by SYSTEM/Administrators,
/// or is a multiply-linked file, when someone holds the dir open with delete
/// access, or when the path stops naming the dir we locked. Run on install
/// and on every service start, before any config is read.
pub fn secure_machine_dir(dir: &Path) -> Result<MachineDirGuard> {
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let created = create_protected_dir(dir)?;
    // Pinned open (see `open_vetted`): nobody can rename the dir away while
    // we hold it, and a pre-existing delete handle makes this open fail.
    let top = open_vetted(dir, true)?;
    if !top.facts.is_dir {
        bail!("{} is not a directory; delete it and run the installer again", dir.display());
    }
    // Never adopt a dir whose current DACL lets non-admins write: someone may
    // already hold a WRITE_DAC handle (exempt from share checks) and rewrite
    // the DACL after we lock it.
    if !created && !acl_policy::dacl_is_admin_only(read_dacl(&top)?.as_deref()) {
        bail!("{}", acl_policy::loose_dacl_message(dir));
    }
    set_dacl(&top, TOP_DACL, PROTECTED_DACL_SECURITY_INFORMATION)?;
    // The path must still name the object we locked before we walk it.
    acl_policy::check_same_object(dir, top.id, id_at_path(dir)?).map_err(anyhow::Error::msg)?;
    secure_children(dir)?;
    for public in ["status.json", crate::history::FILE] {
        let file = dir.join(public);
        if std::fs::symlink_metadata(&file).is_ok() {
            make_status_readable(&file)?;
        }
    }
    Ok(MachineDirGuard { _top: top })
}

/// Let Users read the public status file (the rest of its DACL stays the
/// inherited SYSTEM + Administrators grants).
pub fn make_status_readable(file: &Path) -> Result<()> {
    let h = open_vetted(file, false)?;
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
        let h = open_vetted(&path, false)?;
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

const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

struct Vetted {
    handle: HANDLE,
    path: std::path::PathBuf,
    facts: ObjectFacts,
    id: FileId,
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
///
/// `pin`: also request FILE_LIST_DIRECTORY and share READ|WRITE only (no
/// FILE_SHARE_DELETE). The data-access right matters: opens that ask only for
/// attribute/security rights are exempt from share-mode checks, so without it
/// the missing FILE_SHARE_DELETE would protect nothing.
fn open_vetted(path: &Path, pin: bool) -> Result<Vetted> {
    let w = wide(path.as_os_str());
    let (extra, share) = if pin {
        (FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE)
    } else {
        (0, SHARE_ALL)
    };
    let handle = unsafe {
        CreateFileW(
            w.as_ptr(),
            READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES | extra,
            share,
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
        if err.raw_os_error() == Some(ERROR_SHARING_VIOLATION as i32) {
            bail!("{}", acl_policy::held_open_message(path));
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
        id: FileId { volume: 0, index: 0 },
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
        bail!("query {}: {}", path.display(), std::io::Error::last_os_error());
    }
    v.facts.is_reparse = info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    v.facts.is_dir = info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
    v.facts.links = info.nNumberOfLinks;
    v.id = file_id(&info);
    v.facts.owner = owner_of(handle, path)?;
    acl_policy::check_object(path, &v.facts).map_err(anyhow::Error::msg)?;
    Ok(v)
}

fn file_id(info: &BY_HANDLE_FILE_INFORMATION) -> FileId {
    FileId {
        volume: info.dwVolumeSerialNumber,
        index: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    }
}

/// Identity of whatever `path` names now (no-follow; attributes only).
fn id_at_path(path: &Path) -> Result<FileId> {
    let w = wide(path.as_os_str());
    let handle = unsafe {
        CreateFileW(
            w.as_ptr(),
            FILE_READ_ATTRIBUTES,
            SHARE_ALL,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        bail!("re-open {}: {}", path.display(), std::io::Error::last_os_error());
    }
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(handle, &mut info) } != 0;
    let err = std::io::Error::last_os_error();
    unsafe { CloseHandle(handle) };
    if !ok {
        bail!("query {}: {err}", path.display());
    }
    Ok(file_id(&info))
}

/// The object's current DACL as policy entries; `None` for a NULL DACL.
/// ACE types other than plain allow/deny are reported as an unknown trustee
/// with GENERIC_ALL, so they fail the check (when unsure, refuse).
fn read_dacl(v: &Vetted) -> Result<Option<Vec<acl_policy::Ace>>> {
    const ACCESS_ALLOWED_ACE_TYPE: u8 = 0;
    const ACCESS_DENIED_ACE_TYPE: u8 = 1;
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let rc = unsafe {
        GetSecurityInfo(
            v.handle,
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut dacl,
            std::ptr::null_mut(),
            &mut sd,
        )
    };
    if rc != ERROR_SUCCESS {
        bail!(
            "read DACL of {}: {}",
            v.path.display(),
            std::io::Error::from_raw_os_error(rc as i32)
        );
    }
    let _sd = Sd(sd);
    if dacl.is_null() {
        return Ok(None);
    }
    let mut size: ACL_SIZE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe {
        GetAclInformation(
            dacl,
            &mut size as *mut _ as *mut core::ffi::c_void,
            std::mem::size_of::<ACL_SIZE_INFORMATION>() as u32,
            AclSizeInformation,
        )
    } == 0
    {
        bail!("read DACL size of {}: {}", v.path.display(), std::io::Error::last_os_error());
    }
    let mut out = Vec::with_capacity(size.AceCount as usize);
    for i in 0..size.AceCount {
        let mut p: *mut core::ffi::c_void = std::ptr::null_mut();
        if unsafe { GetAce(dacl, i, &mut p) } == 0 {
            bail!("read ACE {i} of {}: {}", v.path.display(), std::io::Error::last_os_error());
        }
        let ace = unsafe { &*(p as *const ACCESS_ALLOWED_ACE) };
        let kind = ace.Header.AceType;
        let inherit_only = u32::from(ace.Header.AceFlags) & INHERIT_ONLY_ACE != 0;
        out.push(if kind == ACCESS_ALLOWED_ACE_TYPE || kind == ACCESS_DENIED_ACE_TYPE {
            let sid = &ace.SidStart as *const u32 as PSID;
            let who = unsafe {
                if IsWellKnownSid(sid, WinLocalSystemSid) != 0 {
                    OwnerKind::System
                } else if IsWellKnownSid(sid, WinBuiltinAdministratorsSid) != 0 {
                    OwnerKind::Administrators
                } else {
                    OwnerKind::Other
                }
            };
            acl_policy::Ace {
                sid: who,
                mask: ace.Mask,
                inherit_only,
                deny: kind == ACCESS_DENIED_ACE_TYPE,
            }
        } else {
            acl_policy::Ace {
                sid: OwnerKind::Other,
                mask: 0x1000_0000,
                inherit_only: false,
                deny: false,
            }
        });
    }
    Ok(Some(out))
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
pub(super) struct Sd(PSECURITY_DESCRIPTOR);
impl Sd {
    pub(super) fn as_ptr(&self) -> PSECURITY_DESCRIPTOR {
        self.0
    }

    pub(super) fn from_sddl(sddl: &str) -> Result<Sd> {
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
/// Returns true when this call created it.
fn create_protected_dir(dir: &Path) -> Result<bool> {
    let w = wide(dir.as_os_str());
    for sddl in [TOP_CREATE_SDDL, TOP_CREATE_SDDL_NO_OWNER] {
        let sd = Sd::from_sddl(sddl)?;
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd.0,
            bInheritHandle: 0,
        };
        if unsafe { CreateDirectoryW(w.as_ptr(), &sa) } != 0 {
            return Ok(true);
        }
        let err = std::io::Error::last_os_error();
        match err.raw_os_error() {
            Some(e) if e == ERROR_ALREADY_EXISTS as i32 => return Ok(false),
            // The token cannot name Administrators as owner: use its default.
            Some(e) if e == ERROR_INVALID_OWNER as i32 => continue,
            _ => bail!("create {}: {err}", dir.display()),
        }
    }
    bail!("create {}: cannot set owner", dir.display())
}
