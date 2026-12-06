//! Swap a staged binary in for the running one, keeping the previous one as `.old`.

use std::path::Path;

use anyhow::Context;

use super::stage::{old_path, Staged};

/// Replace `exe` with the staged binary, keeping the previous one as `.old`. If the
/// second rename fails the previous binary is put back.
pub fn swap_in(staged: &Staged, exe: &Path) -> anyhow::Result<()> {
    let old = old_path(exe);
    match std::fs::remove_file(&old) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e).context("removing previous .old"),
    }
    std::fs::rename(exe, &old).context("moving current binary aside")?;
    if let Err(e) = std::fs::rename(&staged.path, exe) {
        if let Err(r) = std::fs::rename(&old, exe) {
            return Err(anyhow::anyhow!(
                "installing new binary failed ({e}); restoring the old one also failed ({r})"
            ));
        }
        return Err(e).context("installing new binary (old binary restored)");
    }
    Ok(())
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

    #[test]
    fn discard_removes_staged() {
        let d = tempfile::tempdir().unwrap();
        let st = staged_in(d.path(), "v2");
        discard(&st);
        assert!(!st.path.exists());
        discard(&st); // idempotent
    }
}
