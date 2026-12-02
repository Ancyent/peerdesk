//! ACLs for the machine-wide data dir. Principals are granted by SID, never by
//! name, so localized Windows (e.g. Romanian) works.
//!
//! Threat: before the service is installed, `%ProgramData%` lets ordinary
//! users create folders, so a non-admin can pre-create `PeerDesk` with a
//! `config.json` whose password they know. Repairing the ACL is not enough (the
//! identity itself would be attacker-chosen), so anything not owned by
//! SYSTEM/Administrators is deleted before the dir is (re)secured.

use anyhow::{bail, Context, Result};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::MetadataExt;
use std::path::Path;
use windows_sys::Win32::Foundation::{LocalFree, ERROR_SUCCESS};
use windows_sys::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetNamedSecurityInfoW, SDDL_REVISION_1,
    SE_FILE_OBJECT,
};
use windows_sys::Win32::Security::{
    IsWellKnownSid, WinBuiltinAdministratorsSid, WinLocalSystemSid, OWNER_SECURITY_INFORMATION,
    PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES,
};
use windows_sys::Win32::Storage::FileSystem::CreateDirectoryW;

const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

/// Protected DACL: SYSTEM + Administrators full control, inherited by children.
const DIR_SDDL: &str = "O:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
const DIR_SDDL_NO_OWNER: &str = "D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";

/// Create (if needed) and lock down `dir`: owner Administrators, protected DACL
/// with only SYSTEM (S-1-5-18) and Administrators (S-1-5-32-544), every child
/// reset to inherit it. Anything planted by another owner is deleted first, as
/// are reparse points (junction/symlink tricks). `status.json` is made
/// Users-readable again afterwards. Safe to run on every install and start.
pub fn secure_machine_dir(dir: &Path) -> Result<()> {
    if let Ok(meta) = std::fs::symlink_metadata(dir) {
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            bail!(
                "{} is a reparse point (junction/symlink); refusing to use it",
                dir.display()
            );
        }
        if !meta.is_dir() {
            bail!("{} exists and is not a directory", dir.display());
        }
        if !owner_trusted(dir) {
            tracing::warn!(
                "{} was not created by an administrator; deleting it",
                dir.display()
            );
            force_remove(dir).with_context(|| format!("delete untrusted {}", dir.display()))?;
        }
    }
    if !dir.exists() {
        create_protected_dir(dir)?;
    }

    // Lock the dir itself first, so nothing below is ever exposed.
    icacls(
        dir,
        &[
            "/inheritance:r",
            "/grant:r",
            "*S-1-5-18:(OI)(CI)F",
            "*S-1-5-32-544:(OI)(CI)F",
        ],
    )?;
    purge_untrusted(dir)?;
    icacls(dir, &["/setowner", "*S-1-5-32-544", "/T", "/C"])?;
    // Children: drop explicit ACEs, inherit only the protected grants above.
    for entry in std::fs::read_dir(dir)? {
        icacls(&entry?.path(), &["/reset", "/T", "/C"])?;
    }
    let status = dir.join("status.json");
    if status.exists() {
        make_status_readable(&status)?;
    }
    Ok(())
}

/// Let Users (S-1-5-32-545) read the public status file.
pub fn make_status_readable(file: &Path) -> Result<()> {
    icacls(file, &["/grant", "*S-1-5-32-545:R"])
}

/// Recursively delete reparse points and anything whose owner is not
/// SYSTEM/Administrators.
fn purge_untrusted(dir: &Path) -> Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        let meta = std::fs::symlink_metadata(&path)?;
        let attrs = meta.file_attributes();
        if attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 || !owner_trusted(&path) {
            tracing::warn!(
                "removing {} (reparse point or untrusted owner)",
                path.display()
            );
            force_remove(&path)?;
        } else if attrs & FILE_ATTRIBUTE_DIRECTORY != 0 {
            purge_untrusted(&path)?;
        }
    }
    Ok(())
}

/// Delete `path` even when its owner denied Administrators access. Reparse
/// points are unlinked, never followed. Directories are taken over one level
/// at a time (no recursive takeown that could traverse a planted junction).
fn force_remove(path: &Path) -> Result<()> {
    let meta = std::fs::symlink_metadata(path)?;
    let attrs = meta.file_attributes();
    let is_dir = attrs & FILE_ATTRIBUTE_DIRECTORY != 0;
    if attrs & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return if is_dir {
            std::fs::remove_dir(path)
        } else {
            std::fs::remove_file(path)
        }
        .with_context(|| format!("unlink {}", path.display()));
    }
    if !is_dir {
        if std::fs::remove_file(path).is_ok() {
            return Ok(());
        }
        take_control(path)?;
        let mut perm = std::fs::metadata(path)?.permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perm.set_readonly(false);
        let _ = std::fs::set_permissions(path, perm);
        return std::fs::remove_file(path).with_context(|| format!("delete {}", path.display()));
    }
    take_control(path)?;
    for entry in std::fs::read_dir(path)? {
        force_remove(&entry?.path())?;
    }
    std::fs::remove_dir(path).with_context(|| format!("delete {}", path.display()))
}

/// Make Administrators the owner of `path` (this object only) and grant them
/// full control on it.
fn take_control(path: &Path) -> Result<()> {
    run_tool("takeown", &["/F".as_ref(), path.as_os_str(), "/A".as_ref()])?;
    icacls(path, &["/grant", "*S-1-5-32-544:F"])
}

fn wide(p: &std::ffi::OsStr) -> Vec<u16> {
    p.encode_wide().chain(std::iter::once(0)).collect()
}

/// True when the owner SID is SYSTEM or BUILTIN\Administrators. An owner we
/// cannot even read is not trusted.
fn owner_trusted(path: &Path) -> bool {
    let w = wide(path.as_os_str());
    let mut owner: PSID = std::ptr::null_mut();
    let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    let rc = unsafe {
        GetNamedSecurityInfoW(
            w.as_ptr(),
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
        return false;
    }
    let trusted = unsafe {
        IsWellKnownSid(owner, WinLocalSystemSid) != 0
            || IsWellKnownSid(owner, WinBuiltinAdministratorsSid) != 0
    };
    unsafe { LocalFree(sd) };
    trusted
}

/// Create `dir` with the protected DACL already in place (no window in which
/// it carries `%ProgramData%`'s Users-writable inherited ACL).
fn create_protected_dir(dir: &Path) -> Result<()> {
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let w = wide(dir.as_os_str());
    for sddl in [DIR_SDDL, DIR_SDDL_NO_OWNER] {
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
            bail!(
                "SDDL conversion failed: {}",
                std::io::Error::last_os_error()
            );
        }
        let sa = SECURITY_ATTRIBUTES {
            nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
            lpSecurityDescriptor: sd,
            bInheritHandle: 0,
        };
        let ok = unsafe { CreateDirectoryW(w.as_ptr(), &sa) } != 0;
        let err = std::io::Error::last_os_error();
        unsafe { LocalFree(sd) };
        if ok {
            return Ok(());
        }
        // ERROR_INVALID_OWNER: the token cannot assign Administrators as
        // owner; retry with the default owner (setowner below fixes it).
        if err.raw_os_error() != Some(1307) {
            bail!("create {}: {err}", dir.display());
        }
    }
    bail!("create {}: cannot set owner", dir.display())
}

fn icacls(target: &Path, args: &[&str]) -> Result<()> {
    let mut all: Vec<&std::ffi::OsStr> = vec![target.as_os_str()];
    all.extend(args.iter().map(std::ffi::OsStr::new));
    run_tool("icacls", &all)
}

fn run_tool(program: &str, args: &[&std::ffi::OsStr]) -> Result<()> {
    use std::os::windows::process::CommandExt;
    // The session helper has no console; without CREATE_NO_WINDOW the tool
    // would pop a console window on the user's desktop.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new(program)
        .creation_flags(CREATE_NO_WINDOW)
        .args(args)
        .output()
        .with_context(|| format!("run {program}"))?;
    if !out.status.success() {
        let shown: Vec<String> = args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        bail!(
            "{program} {} failed ({}): {} {}",
            shown.join(" "),
            out.status,
            String::from_utf8_lossy(&out.stdout).trim(),
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(())
}
