//! Machine-wide config location: default directory, one-time migration from the
//! per-user config, and the public (secret-free) status file.

use crate::config::Config;
use crate::session_gate::Visitor;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Machine-wide data dir: `%ProgramData%\PeerDesk` on Windows; on Linux the
/// config dir of the HOME the systemd unit pins, i.e. where the service reads
/// its config.json (`/root/.config/peerdesk`).
pub fn default_dir() -> PathBuf {
    #[cfg(windows)]
    {
        let base = std::env::var_os("ProgramData")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData"));
        base.join("PeerDesk")
    }
    #[cfg(target_os = "linux")]
    {
        PathBuf::from(crate::service::LINUX_SERVICE_HOME)
            .join(".config")
            .join("peerdesk")
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        PathBuf::from("/var/lib/peerdesk")
    }
}

pub fn logs_dir(dir: &Path) -> PathBuf {
    dir.join("logs")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Migration {
    AlreadyPresent,
    Copied,
    NothingToCopy,
}

/// Copy the user's config (and settings) into the machine dir. Each file is
/// copied only if its machine counterpart is absent, so re-running is safe.
pub fn migrate_from_user(user_cfg: &Path, user_settings: &Path, machine_dir: &Path) -> Result<Migration> {
    let m_cfg = machine_dir.join("config.json");
    let m_set = machine_dir.join("peerdesk-settings.json");
    let result = if m_cfg.exists() {
        Migration::AlreadyPresent
    } else if user_cfg.exists() {
        std::fs::create_dir_all(machine_dir)
            .with_context(|| format!("create {}", machine_dir.display()))?;
        copy_atomic(user_cfg, &m_cfg).context("copy user config to machine dir")?;
        Migration::Copied
    } else {
        Migration::NothingToCopy
    };
    if result != Migration::NothingToCopy && !m_set.exists() && user_settings.exists() {
        std::fs::create_dir_all(machine_dir)?;
        copy_atomic(user_settings, &m_set).context("copy user settings to machine dir")?;
    }
    Ok(result)
}

/// What `--install-service` does with the access password.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallPassword {
    /// `--password` (or a deploy file) was given: it always wins.
    Explicit,
    /// No config existed before this install (a brand-new identity, or one
    /// just migrated from the desktop app): set a freshly generated password
    /// and print it. A migrated config's password was chosen for attended
    /// use and was never shown by the installer, so it must not silently
    /// become the unattended password.
    GenerateAndShow,
    /// Re-run over an existing config without `--password`: keep it, so an
    /// upgrade never locks anyone out.
    Keep,
}

/// `had_config` is whether the target config existed BEFORE this install
/// (before any migration).
pub fn install_password(had_config: bool, explicit: bool) -> InstallPassword {
    if explicit {
        InstallPassword::Explicit
    } else if had_config {
        InstallPassword::Keep
    } else {
        InstallPassword::GenerateAndShow
    }
}

/// Copy to `<dst>.tmp`, then rename over `dst`: a crash never leaves a
/// half-written config (it holds the identity and the api_key).
fn copy_atomic(src: &Path, dst: &Path) -> Result<()> {
    let mut tmp = dst.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::copy(src, &tmp)?;
    std::fs::rename(&tmp, dst)?;
    Ok(())
}

/// Public agent status; must never carry secrets.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Status {
    pub peer_id: String,
    pub server_url: Option<String>,
    pub connected: bool,
    /// A viewer session is connected right now (an update waits for it to end).
    #[serde(default)]
    pub viewer_active: bool,
    /// Who that is, for the person at this machine.
    #[serde(default)]
    pub visitor: Option<Visitor>,
    pub updated_at: String,
}

/// Atomic write: `status.json.tmp` then rename over `status.json`.
pub fn write_status(dir: &Path, s: &Status) -> Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join("status.json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(s)?)?;
    std::fs::rename(&tmp, dir.join("status.json"))?;
    Ok(())
}

pub fn read_status(dir: &Path) -> Option<Status> {
    let raw = std::fs::read_to_string(dir.join("status.json")).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Whether status.json reports a viewer session, failing closed: a missing
/// file means none, but an unreadable or garbled one counts as a session
/// (the updater re-checks a minute later).
pub fn viewer_active_at(dir: &Path) -> bool {
    viewer_active_from(std::fs::read_to_string(dir.join("status.json")))
}

fn viewer_active_from(read: std::io::Result<String>) -> bool {
    match read {
        Ok(raw) => serde_json::from_str::<Status>(&raw)
            .map(|s| s.viewer_active)
            .unwrap_or(true),
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}

pub fn status_for(cfg: &Config, connected: bool, visitor: Option<Visitor>) -> Status {
    Status {
        peer_id: cfg.peer_id.clone(),
        server_url: cfg.server_url.clone(),
        connected,
        viewer_active: visitor.is_some(),
        visitor,
        updated_at: now_rfc3339(),
    }
}

/// Rewrite a `connected:true` (or `viewer_active:true`) status as disconnected
/// with no viewer. For the service: the helper that wrote it may have been
/// killed or crashed before it could. Returns whether the file was rewritten
/// (false: missing or already both false).
pub fn mark_disconnected(dir: &Path) -> Result<bool> {
    match read_status(dir) {
        Some(s) if s.connected || s.viewer_active => {
            let s = Status { connected: false, viewer_active: false, visitor: None, updated_at: now_rfc3339(), ..s };
            write_status(dir, &s)?;
            Ok(true)
        }
        _ => Ok(false),
    }
}

fn now_rfc3339() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    rfc3339_utc(secs)
}

/// Unix seconds -> `YYYY-MM-DDTHH:MM:SSZ` (civil-from-days, no extra dependency).
fn rfc3339_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn viewer_active_fails_closed() {
        use std::io::{Error, ErrorKind};
        // No status file: no helper has reported a session.
        assert!(!super::viewer_active_from(Err(Error::from(ErrorKind::NotFound))));
        // Unreadable or garbled: assume a session (the updater re-checks in 60 s).
        assert!(super::viewer_active_from(Err(Error::from(ErrorKind::PermissionDenied))));
        assert!(super::viewer_active_from(Ok("{not json".into())));
        let st = |v: bool| {
            format!(r#"{{"peer_id":"p","server_url":null,"connected":true,"viewer_active":{v},"updated_at":"t"}}"#)
        };
        assert!(super::viewer_active_from(Ok(st(true))));
        assert!(!super::viewer_active_from(Ok(st(false))));
    }

    use super::*;
    use crate::config::Config;
    use std::path::Path;

    fn cfg(id: &str) -> Config {
        Config {
            peer_id: id.into(),
            password_hash: "h".into(),
            server_url: Some("https://s.example".into()),
            api_key: Some("pd_x".into()),
            pending_token: Some("tok".into()),
            hmac_key: Some("hk".into()),
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        }
    }
    fn dirs3() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf, std::path::PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let uc = t.path().join("user").join("config.json");
        std::fs::create_dir_all(uc.parent().unwrap()).unwrap();
        let us = t.path().join("user").join("peerdesk-settings.json");
        let m = t.path().join("machine");
        (t, uc, us, m)
    }

    #[test]
    fn migrate_copies_user_config_when_machine_absent() {
        let (_t, uc, us, m) = dirs3();
        cfg("123456789").save(&uc).unwrap();
        assert_eq!(migrate_from_user(&uc, &us, &m).unwrap(), Migration::Copied);
        let got = Config::load(&m.join("config.json")).unwrap();
        assert_eq!(got.peer_id, "123456789");
        assert_eq!(got.api_key.as_deref(), Some("pd_x"));
        assert_eq!(got.hmac_key.as_deref(), Some("hk"));
        assert_eq!(got.pending_token.as_deref(), Some("tok"));
        assert!(!m.join("config.json.tmp").exists());
    }

    #[test]
    fn migrate_keeps_existing_machine_config() {
        let (_t, uc, us, m) = dirs3();
        cfg("222222222").save(&uc).unwrap();
        std::fs::create_dir_all(&m).unwrap();
        cfg("111111111").save(&m.join("config.json")).unwrap();
        assert_eq!(migrate_from_user(&uc, &us, &m).unwrap(), Migration::AlreadyPresent);
        assert_eq!(Config::load(&m.join("config.json")).unwrap().peer_id, "111111111");
    }

    #[test]
    fn migrate_nothing_when_no_user_config() {
        let (_t, uc, us, m) = dirs3();
        assert_eq!(migrate_from_user(&uc, &us, &m).unwrap(), Migration::NothingToCopy);
        assert!(!m.join("config.json").exists());
    }

    #[test]
    fn migrate_copies_settings_only_if_absent() {
        let (_t, uc, us, m) = dirs3();
        cfg("123456789").save(&uc).unwrap();
        std::fs::write(&us, "USER").unwrap();
        migrate_from_user(&uc, &us, &m).unwrap();
        assert_eq!(std::fs::read_to_string(m.join("peerdesk-settings.json")).unwrap(), "USER");
        std::fs::write(&us, "NEWER").unwrap();
        migrate_from_user(&uc, &us, &m).unwrap();
        assert_eq!(std::fs::read_to_string(m.join("peerdesk-settings.json")).unwrap(), "USER");
    }

    #[test]
    fn install_password_decisions() {
        // First install, migrated or brand new, no --password: new shown password.
        assert_eq!(install_password(false, false), InstallPassword::GenerateAndShow);
        // Re-run over an existing machine config: keep it (no lockout).
        assert_eq!(install_password(true, false), InstallPassword::Keep);
        // --password always wins.
        assert_eq!(install_password(false, true), InstallPassword::Explicit);
        assert_eq!(install_password(true, true), InstallPassword::Explicit);
    }

    #[test]
    fn mark_disconnected_clears_a_connected_status_left_behind() {
        // The helper writes connected:true and may then be killed (session
        // change, logoff, service stop) before it can say otherwise.
        let t = tempfile::tempdir().unwrap();
        let s = Status {
            peer_id: "123456789".into(),
            server_url: Some("https://s.example".into()),
            connected: true,
            viewer_active: false,
            visitor: None,
            updated_at: "2026-01-02T03:04:05Z".into(),
        };
        write_status(t.path(), &s).unwrap();
        assert!(mark_disconnected(t.path()).unwrap());
        let after = read_status(t.path()).unwrap();
        assert!(!after.connected);
        assert_eq!(after.peer_id, s.peer_id);
        assert_eq!(after.server_url, s.server_url);
        assert_ne!(after.updated_at, s.updated_at);

        // Already disconnected, or no file at all: nothing to write.
        assert!(!mark_disconnected(t.path()).unwrap());
        let empty = tempfile::tempdir().unwrap();
        assert!(!mark_disconnected(empty.path()).unwrap());
        assert!(!empty.path().join("status.json").exists());
    }

    #[test]
    fn status_without_viewer_active_reads_as_false() {
        let raw = r#"{"peer_id":"1","server_url":null,"connected":true,"updated_at":"x"}"#;
        let s: Status = serde_json::from_str(raw).unwrap();
        assert!(!s.viewer_active);
    }

    #[test]
    fn mark_disconnected_clears_viewer_active() {
        let t = tempfile::tempdir().unwrap();
        let mut s = Status {
            peer_id: "123456789".into(),
            server_url: None,
            connected: true,
            viewer_active: true,
            visitor: None,
            updated_at: "2026-01-02T03:04:05Z".into(),
        };
        write_status(t.path(), &s).unwrap();
        assert!(mark_disconnected(t.path()).unwrap());
        let after = read_status(t.path()).unwrap();
        assert!(!after.connected && !after.viewer_active);

        // A viewer still marked active is stale even when signaling is already down.
        s.connected = false;
        write_status(t.path(), &s).unwrap();
        assert!(mark_disconnected(t.path()).unwrap());
        assert!(!read_status(t.path()).unwrap().viewer_active);
    }

    #[test]
    fn status_for_sets_viewer_active() {
        let v = Visitor { remote_ip: "203.0.113.24".into(), name: None, since: 1, control: true, paused: false };
        assert!(status_for(&cfg("123456789"), true, Some(v)).viewer_active);
        assert!(!status_for(&cfg("123456789"), true, None).viewer_active);
    }

    #[test]
    fn status_roundtrip() {
        let t = tempfile::tempdir().unwrap();
        let s = Status {
            peer_id: "123456789".into(),
            server_url: Some("https://s.example".into()),
            connected: true,
            viewer_active: false,
            visitor: None,
            updated_at: "2026-01-02T03:04:05Z".into(),
        };
        write_status(t.path(), &s).unwrap();
        assert_eq!(read_status(t.path()), Some(s));
        let raw = std::fs::read_to_string(t.path().join("status.json")).unwrap();
        for k in ["password", "hmac", "api_key"] {
            assert!(!raw.contains(k), "{k} leaked");
        }
        assert!(!t.path().join("status.json.tmp").exists());
        assert_eq!(read_status(Path::new("/nonexistent-dir-xyz")), None);
    }

    #[test]
    fn status_for_copies_identity() {
        let s = status_for(&cfg("123456789"), false, None);
        assert_eq!(s.peer_id, "123456789");
        assert_eq!(s.server_url.as_deref(), Some("https://s.example"));
        assert!(!s.connected);
        assert!(s.updated_at.ends_with('Z'));
    }

    #[test]
    fn rfc3339_known_values() {
        assert_eq!(rfc3339_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(rfc3339_utc(1_709_210_096), "2024-02-29T12:34:56Z");
    }

    #[test]
    fn logs_dir_is_subdir() {
        assert_eq!(logs_dir(Path::new("/m")), Path::new("/m/logs"));
    }
}
