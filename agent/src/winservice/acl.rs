//! ACLs for the machine-wide data dir. Principals are granted by SID, never by
//! name, so localized Windows (e.g. Romanian) works.

use anyhow::{bail, Context, Result};
use std::path::Path;

/// Protect `dir`: drop inherited ACEs and grant only SYSTEM (S-1-5-18) and
/// Administrators (S-1-5-32-544) full control, inherited by children.
pub fn secure_machine_dir(dir: &Path) -> Result<()> {
    icacls(
        dir,
        &[
            "/inheritance:r",
            "/grant:r",
            "*S-1-5-18:(OI)(CI)F",
            "*S-1-5-32-544:(OI)(CI)F",
        ],
    )
}

/// Let Users (S-1-5-32-545) read the public status file.
pub fn make_status_readable(file: &Path) -> Result<()> {
    icacls(file, &["/grant", "*S-1-5-32-545:R"])
}

fn icacls(target: &Path, args: &[&str]) -> Result<()> {
    use std::os::windows::process::CommandExt;
    // The session helper has no console; without CREATE_NO_WINDOW icacls
    // would pop a console window on the user's desktop.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("icacls")
        .creation_flags(CREATE_NO_WINDOW)
        .arg(target)
        .args(args)
        .output()
        .context("run icacls")?;
    if !out.status.success() {
        bail!(
            "icacls {} {} failed ({}): {}",
            target.display(),
            args.join(" "),
            out.status,
            String::from_utf8_lossy(&out.stdout).trim()
        );
    }
    Ok(())
}
