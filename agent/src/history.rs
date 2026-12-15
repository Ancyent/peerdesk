//! Who connected to this machine, for the person who uses it: a short list
//! kept next to the config and shown by the desktop app.
//!
//! A row is written when the session starts and completed when it ends, so a
//! crash or a power cut loses only how long it lasted.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

pub const FILE: &str = "history.json";
/// Older rows fall off the end.
const KEEP: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Connected,
    /// Someone here said no.
    Declined,
    /// Nobody here answered in time.
    Unanswered,
    /// The settings let nobody in.
    AccessOff,
    /// macOS did not yet let this machine's screen be seen.
    ScreenNotAllowed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    /// Unix seconds.
    pub at: u64,
    pub remote_ip: String,
    /// The account's name, when the viewer was signed in.
    #[serde(default)]
    pub name: Option<String>,
    pub outcome: Outcome,
    /// They could use the mouse and keyboard, not only watch.
    #[serde(default)]
    pub control: bool,
    /// How long it lasted. Absent while it runs, and when it was cut short.
    #[serde(default)]
    pub seconds: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct History {
    path: PathBuf,
    /// The service's file, which the people who use the machine may read.
    public: bool,
}

impl History {
    pub fn new(dir: &Path, public: bool) -> Self {
        Self { path: dir.join(FILE), public }
    }

    pub fn add(&self, entry: Entry) {
        let all: Vec<Entry> =
            std::iter::once(entry).chain(read(&self.path)).take(KEEP).collect();
        self.write(&all);
    }

    /// The session that started at `at` is over.
    pub fn finish(&self, at: u64, seconds: u64) {
        let mut all = read(&self.path);
        let open = |e: &&mut Entry| e.at == at && e.outcome == Outcome::Connected && e.seconds.is_none();
        if let Some(e) = all.iter_mut().find(open) {
            e.seconds = Some(seconds);
            self.write(&all);
        }
    }

    /// The list is a convenience: failing to keep it must not stop a session.
    fn write(&self, all: &[Entry]) {
        if let Err(e) = self.try_write(all) {
            tracing::warn!("could not write {}: {e:#}", self.path.display());
        }
    }

    fn try_write(&self, all: &[Entry]) -> anyhow::Result<()> {
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string(all)?)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
        }
        std::fs::rename(&tmp, &self.path)?;
        #[cfg(windows)]
        if self.public {
            crate::winservice::acl::make_status_readable(&self.path)?;
        }
        #[cfg(not(windows))]
        let _ = self.public;
        Ok(())
    }
}

/// Newest first. A missing or damaged file reads as an empty list.
pub fn read(path: &Path) -> Vec<Entry> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(at: u64) -> Entry {
        Entry { at, remote_ip: "203.0.113.24".into(), name: None, outcome: Outcome::Connected, control: true, seconds: None }
    }

    #[test]
    fn a_row_is_there_from_the_start_and_completed_at_the_end() {
        let dir = tempfile::tempdir().unwrap();
        let h = History::new(dir.path(), false);
        h.add(entry(10));
        h.add(entry(20));
        assert_eq!(read(&dir.path().join(FILE))[0].seconds, None);
        h.finish(10, 7);
        let all = read(&dir.path().join(FILE));
        assert_eq!(all.iter().map(|e| (e.at, e.seconds)).collect::<Vec<_>>(), [(20, None), (10, Some(7))]);
    }

    #[test]
    fn the_list_stays_short() {
        let dir = tempfile::tempdir().unwrap();
        let h = History::new(dir.path(), false);
        (0..KEEP as u64 + 5).for_each(|at| h.add(entry(at)));
        let all = read(&dir.path().join(FILE));
        assert_eq!((all.len(), all[0].at), (KEEP, KEEP as u64 + 4));
    }

    #[test]
    fn a_damaged_file_starts_over() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), "{not json").unwrap();
        let h = History::new(dir.path(), false);
        h.add(entry(1));
        assert_eq!(read(&dir.path().join(FILE)).len(), 1);
    }
}
