//! Swap a staged binary in for the running one, keeping the previous one as `.old`.

use std::path::Path;

use anyhow::Context;

use super::stage::{old_path, Staged};

/// Replace `exe` with the staged binary, keeping the previous one as `.old`.
///
/// Unix: `.old` is a hard link (or copy) of `exe`, then `.new` is renamed over `exe`
/// atomically, so `exe` always exists. Windows: a running exe cannot be overwritten but
/// can be renamed, so `exe` moves aside first and is restored if installing fails.
pub fn swap_in(staged: &Staged, exe: &Path) -> anyhow::Result<()> {
    let old = old_path(exe);
    match std::fs::remove_file(&old) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e).context("removing previous .old"),
    }
    install(staged, exe, &old)?;
    sync_parent(exe);
    Ok(())
}

#[cfg(unix)]
fn install(staged: &Staged, exe: &Path, old: &Path) -> anyhow::Result<()> {
    if std::fs::hard_link(exe, old).is_err() {
        std::fs::copy(exe, old).context("keeping the current binary as .old")?;
    }
    std::fs::rename(&staged.path, exe).context("installing new binary")?;
    Ok(())
}

#[cfg(not(unix))]
fn install(staged: &Staged, exe: &Path, old: &Path) -> anyhow::Result<()> {
    install_moving_aside(
        &staged.path,
        exe,
        old,
        |a, b| std::fs::rename(a, b),
        |a, b| std::fs::copy(a, b).map(|_| ()),
    )
}

/// The Windows install, with the file operations injected (tested on every
/// platform). `exe` moves aside to `old`, `new` takes its place; if that fails
/// the old binary is put back, by rename or, failing that, by copy.
#[cfg_attr(unix, allow(dead_code))]
fn install_moving_aside(
    new: &Path,
    exe: &Path,
    old: &Path,
    rename: impl Fn(&Path, &Path) -> std::io::Result<()>,
    copy: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> anyhow::Result<()> {
    rename(exe, old).context("moving current binary aside")?;
    if let Err(e) = rename(new, exe) {
        if let Err(r) = rename(old, exe) {
            // Last resort: a copy of the old binary, so the service can start.
            if let Err(c) = copy(old, exe) {
                return Err(anyhow::anyhow!(
                    "installing new binary failed ({e}); restoring the old one also failed \
                     (rename: {r}; copy: {c})"
                ));
            }
            return Err(e).context("installing new binary (old binary copied back)");
        }
        return Err(e).context("installing new binary (old binary restored)");
    }
    Ok(())
}

/// Make the renames durable (unix: fsync the directory).
fn sync_parent(exe: &Path) {
    #[cfg(unix)]
    if let Some(dir) = exe.parent() {
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    #[cfg(not(unix))]
    let _ = exe;
}

/// Remove a staged binary (no error if already gone).
pub fn discard(staged: &Staged) {
    let _ = std::fs::remove_file(&staged.path);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn staged_in(dir: &Path, body: &str) -> Staged {
        let p = super::super::stage::new_path(&dir.join("peerdesk-agent"));
        fs::write(&p, body).unwrap();
        Staged { path: p, version: "9.9.9".into() }
    }

    #[test]
    fn swap_keeps_old_and_installs_new() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v1").unwrap();
        let st = staged_in(d.path(), "v2");
        swap_in(&st, &exe).unwrap();
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v2");
        assert_eq!(fs::read_to_string(old_path(&exe)).unwrap(), "v1");
        assert!(!st.path.exists());
    }

    #[test]
    fn swap_replaces_existing_old() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v2").unwrap();
        fs::write(old_path(&exe), "ancient").unwrap();
        let st = staged_in(d.path(), "v3");
        swap_in(&st, &exe).unwrap();
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v3");
        assert_eq!(fs::read_to_string(old_path(&exe)).unwrap(), "v2");
    }

    #[test]
    fn failed_second_rename_restores_exe() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v1").unwrap();
        // staged file does not exist, so the second rename fails (root-proof)
        let st = Staged { path: super::super::stage::new_path(&exe), version: "9".into() };
        assert!(swap_in(&st, &exe).is_err());
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v1");
    }

    #[cfg(unix)]
    #[test]
    fn read_only_dir_leaves_exe_untouched() {
        use std::os::unix::fs::PermissionsExt;
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v1").unwrap();
        let st = staged_in(d.path(), "v2");
        fs::set_permissions(d.path(), fs::Permissions::from_mode(0o555)).unwrap();
        let probe = d.path().join("probe");
        let writable = fs::write(&probe, "x").is_ok();
        if writable {
            let _ = fs::remove_file(&probe);
            fs::set_permissions(d.path(), fs::Permissions::from_mode(0o755)).unwrap();
            eprintln!("SKIPPED read_only_dir test: running as root, permissions not enforced");
            return;
        }
        let r = swap_in(&st, &exe);
        fs::set_permissions(d.path(), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(r.is_err());
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v1");
    }

    #[cfg(unix)]
    #[test]
    fn unix_swap_never_leaves_exe_missing_on_failure() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v1").unwrap();
        let st = Staged { path: super::super::stage::new_path(&exe), version: "9".into() };
        assert!(swap_in(&st, &exe).is_err());
        assert!(exe.exists());
    }

    /// Windows path: installing fails and so does renaming the old binary
    /// back; it is then copied back so the service still has an exe to start.
    #[test]
    fn moving_aside_falls_back_to_copy_when_restore_rename_fails() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent.exe");
        let old = d.path().join("peerdesk-agent.old.exe");
        let new = d.path().join("peerdesk-agent.new.exe");
        fs::write(&exe, "v1").unwrap();
        fs::write(&new, "v2").unwrap();
        let rename = |a: &Path, b: &Path| {
            if a == exe.as_path() {
                fs::rename(a, b)
            } else {
                Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "locked"))
            }
        };
        let copy = |a: &Path, b: &Path| fs::copy(a, b).map(|_| ());
        let r = install_moving_aside(&new, &exe, &old, rename, copy);
        assert!(r.is_err());
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v1");
    }

    #[test]
    fn moving_aside_installs_new() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent.exe");
        let old = d.path().join("peerdesk-agent.old.exe");
        let new = d.path().join("peerdesk-agent.new.exe");
        fs::write(&exe, "v1").unwrap();
        fs::write(&new, "v2").unwrap();
        install_moving_aside(&new, &exe, &old, |a, b| fs::rename(a, b), |_, _| unreachable!()).unwrap();
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v2");
        assert_eq!(fs::read_to_string(&old).unwrap(), "v1");
    }

    #[test]
    fn discard_removes_staged() {
        let d = tempfile::tempdir().unwrap();
        let st = staged_in(d.path(), "v2");
        discard(&st);
        assert!(!st.path.exists());
        discard(&st); // idempotent
    }
}
