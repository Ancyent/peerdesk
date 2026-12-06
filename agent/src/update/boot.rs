//! Boot confirmation and automatic rollback after a self-update.
//!
//! After a swap the updater records `pending { from, to, starts: 0 }` beside the
//! binary. Every start of `to` (and, on Windows, every early helper crash) counts
//! one unconfirmed start; running [`STABLE_AFTER`] clears it. At
//! [`ROLLBACK_AT`] unconfirmed starts the previous binary (`.old`) is put back
//! and `to` is remembered as bad, so the updater skips it until a newer release.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Context;
use serde::{Deserialize, Serialize};

use super::stage::old_path;

/// Uptime after which the running version counts as good.
pub const STABLE_AFTER: Duration = Duration::from_secs(120);
/// Unconfirmed starts (the first start included) that trigger a rollback.
pub const ROLLBACK_AT: u32 = 3;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pending {
    pub from: String,
    pub to: String,
    pub starts: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct State {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<Pending>,
    /// A version rolled back from; never installed again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bad_version: Option<String>,
}

/// What to do after counting a start (or an early crash).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Nothing pending for this version.
    Settled,
    /// Pending confirmation; keep running, confirm after [`STABLE_AFTER`].
    Unconfirmed,
    /// Too many unconfirmed starts: roll back to `from`.
    RollBack(Pending),
}

pub fn state_path(exe: &Path) -> PathBuf {
    exe.with_file_name("peerdesk-agent.update-state.json")
}

/// Where a rolled-back running image is moved aside (Windows only).
pub fn bad_path(exe: &Path) -> PathBuf {
    if cfg!(windows) {
        exe.with_file_name("peerdesk-agent.bad.exe")
    } else {
        exe.with_file_name("peerdesk-agent.bad")
    }
}

/// A missing or unreadable state file reads as empty (nothing pending).
pub fn load(exe: &Path) -> State {
    std::fs::read(state_path(exe))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save(exe: &Path, s: &State) -> anyhow::Result<()> {
    let path = state_path(exe);
    if *s == State::default() {
        return match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        };
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(s)?)?;
    std::fs::rename(&tmp, &path).context("saving update state")?;
    Ok(())
}

/// Record a swap from `from` to `to`; called right after the new binary is in place.
pub fn record_swap(exe: &Path, from: &str, to: &str) -> anyhow::Result<()> {
    let mut s = load(exe);
    s.pending = Some(Pending { from: from.into(), to: to.into(), starts: 0 });
    save(exe, &s)
}

/// Count one unconfirmed start of `version` (pure). A pending entry for another
/// version is stale (the swap never ran, or a rollback already happened) and is dropped.
pub fn count_start(s: &mut State, version: &str) -> Verdict {
    match &mut s.pending {
        Some(p) if p.to == version => {
            p.starts += 1;
            if p.starts >= ROLLBACK_AT {
                Verdict::RollBack(p.clone())
            } else {
                Verdict::Unconfirmed
            }
        }
        Some(_) => {
            s.pending = None;
            Verdict::Settled
        }
        None => Verdict::Settled,
    }
}

/// Count a start (or an early crash, on Windows) of `version` and persist it.
pub fn on_start(exe: &Path, version: &str) -> Verdict {
    let mut s = load(exe);
    let before = s.clone();
    let v = count_start(&mut s, version);
    if s != before {
        if let Err(e) = save(exe, &s) {
            tracing::warn!("auto-update: {e:#}");
        }
    }
    match &v {
        Verdict::Unconfirmed => {
            let n = s.pending.as_ref().map_or(0, |p| p.starts);
            tracing::info!(
                "auto-update: v{version} unconfirmed start {n} of {ROLLBACK_AT}; confirmed after {}s",
                STABLE_AFTER.as_secs()
            );
        }
        Verdict::RollBack(p) => tracing::error!(
            "auto-update: v{} did not stay up (unconfirmed start {} of {ROLLBACK_AT}); rolling back to v{}",
            p.to,
            p.starts,
            p.from
        ),
        Verdict::Settled => {}
    }
    v
}

/// Remove the image a Windows rollback moved aside (a no-op when there is none).
pub fn remove_bad_image(exe: &Path) {
    let _ = std::fs::remove_file(bad_path(exe));
}

/// The running `version` has been up long enough: it is good.
pub fn confirm(exe: &Path, version: &str) {
    let mut s = load(exe);
    if s.pending.as_ref().is_some_and(|p| p.to == version) {
        s.pending = None;
        match save(exe, &s) {
            Ok(()) => tracing::info!("auto-update: v{version} confirmed"),
            Err(e) => tracing::warn!("auto-update: confirming v{version}: {e:#}"),
        }
    }
}

/// Windows service: a freshly updated binary is good once its helper has run
/// [`STABLE_AFTER`], or, with no console session to run one in, once the
/// service itself has.
pub fn service_is_stable(helper_up: Option<Duration>, has_console: bool, service_up: Duration) -> bool {
    match helper_up {
        Some(up) => up >= STABLE_AFTER,
        None => !has_console && service_up >= STABLE_AFTER,
    }
}

/// True while `version` waits for confirmation.
pub fn is_pending(exe: &Path, version: &str) -> bool {
    load(exe).pending.is_some_and(|p| p.to == version)
}

/// True when `version` is the one a rollback marked bad.
pub fn is_bad(exe: &Path, version: &str) -> bool {
    load(exe).bad_version.as_deref() == Some(version)
}

/// Put `.old` back in place of `exe` and remember `p.to` as bad. The state is
/// cleared even when there is nothing to roll back to, so a missing `.old`
/// cannot cause a rollback loop.
pub fn roll_back(exe: &Path, p: &Pending) -> anyhow::Result<()> {
    let mut s = load(exe);
    s.pending = None;
    s.bad_version = Some(p.to.clone());
    save(exe, &s)?;
    let old = old_path(exe);
    if !old.exists() {
        anyhow::bail!("no previous binary ({}) to roll back to", old.display());
    }
    restore(exe, &old)
}

#[cfg(unix)]
fn restore(exe: &Path, old: &Path) -> anyhow::Result<()> {
    // Atomic: the running (bad) image keeps its inode until we exec.
    std::fs::rename(old, exe).context("restoring the previous binary")
}

#[cfg(not(unix))]
fn restore(exe: &Path, old: &Path) -> anyhow::Result<()> {
    // A running exe cannot be overwritten, only renamed.
    let bad = bad_path(exe);
    let _ = std::fs::remove_file(&bad);
    std::fs::rename(exe, &bad).context("moving the failed binary aside")?;
    if let Err(e) = std::fs::rename(old, exe) {
        let _ = std::fs::rename(&bad, exe);
        return Err(e).context("restoring the previous binary");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn pending(to: &str, starts: u32) -> State {
        State {
            pending: Some(Pending { from: "1.0.0".into(), to: to.into(), starts }),
            bad_version: None,
        }
    }

    #[test]
    fn third_unconfirmed_start_rolls_back() {
        let mut s = pending("1.1.0", 0);
        assert_eq!(count_start(&mut s, "1.1.0"), Verdict::Unconfirmed);
        assert_eq!(count_start(&mut s, "1.1.0"), Verdict::Unconfirmed);
        assert!(matches!(count_start(&mut s, "1.1.0"), Verdict::RollBack(p) if p.from == "1.0.0"));
    }

    #[test]
    fn pending_for_another_version_is_dropped() {
        let mut s = pending("1.1.0", 2);
        assert_eq!(count_start(&mut s, "1.0.0"), Verdict::Settled);
        assert!(s.pending.is_none());
    }

    #[test]
    fn nothing_pending_is_settled() {
        let mut s = State::default();
        assert_eq!(count_start(&mut s, "1.0.0"), Verdict::Settled);
    }

    #[test]
    fn start_counts_persist_and_confirm_clears() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        record_swap(&exe, "1.0.0", "1.1.0").unwrap();
        assert!(is_pending(&exe, "1.1.0"));
        assert_eq!(on_start(&exe, "1.1.0"), Verdict::Unconfirmed);
        assert_eq!(load(&exe).pending.unwrap().starts, 1);
        confirm(&exe, "1.1.0");
        assert!(!state_path(&exe).exists(), "an empty state leaves no file");
        assert_eq!(on_start(&exe, "1.1.0"), Verdict::Settled);
    }

    #[test]
    fn confirm_of_another_version_keeps_pending() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        record_swap(&exe, "1.0.0", "1.1.0").unwrap();
        confirm(&exe, "1.0.0");
        assert!(load(&exe).pending.is_some());
    }

    #[test]
    fn rollback_restores_old_and_marks_bad() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v2").unwrap();
        fs::write(old_path(&exe), "v1").unwrap();
        record_swap(&exe, "1.0.0", "1.1.0").unwrap();
        let p = load(&exe).pending.unwrap();
        roll_back(&exe, &p).unwrap();
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v1");
        assert!(is_bad(&exe, "1.1.0"));
        assert!(!is_bad(&exe, "1.2.0"));
        assert!(load(&exe).pending.is_none());
    }

    #[test]
    fn rollback_without_old_clears_pending_and_errs() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v2").unwrap();
        record_swap(&exe, "1.0.0", "1.1.0").unwrap();
        let p = load(&exe).pending.unwrap();
        assert!(roll_back(&exe, &p).is_err());
        assert_eq!(fs::read_to_string(&exe).unwrap(), "v2");
        assert!(load(&exe).pending.is_none(), "no rollback loop");
        assert!(is_bad(&exe, "1.1.0"));
    }

    #[test]
    fn a_new_swap_keeps_the_bad_version() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(&exe, "v2").unwrap();
        fs::write(old_path(&exe), "v1").unwrap();
        record_swap(&exe, "1.0.0", "1.1.0").unwrap();
        roll_back(&exe, &load(&exe).pending.unwrap()).unwrap();
        record_swap(&exe, "1.0.0", "1.2.0").unwrap();
        assert!(is_bad(&exe, "1.1.0"));
    }

    #[test]
    fn service_stability_needs_a_helper_that_stays_up() {
        let s = Duration::from_secs;
        assert!(service_is_stable(Some(s(120)), true, s(500)));
        assert!(!service_is_stable(Some(s(30)), true, s(500)));
        // A console but no helper (crashed, in backoff): not yet.
        assert!(!service_is_stable(None, true, s(500)));
        // Nobody signed in: the service staying up is all there is to check.
        assert!(service_is_stable(None, false, s(120)));
        assert!(!service_is_stable(None, false, s(60)));
    }

    #[test]
    fn corrupt_state_reads_as_empty() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        fs::write(state_path(&exe), "{not json").unwrap();
        assert_eq!(load(&exe), State::default());
    }
}
