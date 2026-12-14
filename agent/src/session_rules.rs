//! What this machine does by itself about a session: ends one whose person
//! went away, and locks the screen behind one that is over.

use crate::config::AppSettings;
use crate::session_gate::SessionGate;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::Instant;

/// A lost connection usually comes back by itself within this; whoever does
/// should not meet a locked screen. Viewers keep trying for about as long.
const LOST: Duration = Duration::from_secs(60);
/// Someone who left is gone, but a viewer also hangs up to make a fresh
/// connection at once when its own went quiet.
const LEFT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SessionRules {
    /// End a session after this long without anything from its person.
    pub idle: Option<Duration>,
    /// Lock the screen when a session is over.
    pub lock: bool,
}

impl From<&AppSettings> for SessionRules {
    fn from(s: &AppSettings) -> Self {
        Self {
            idle: s
                .auto_disconnect_minutes
                .filter(|m| *m > 0)
                .map(|m| Duration::from_secs(u64::from(m) * 60)),
            lock: s.lock_screen_after_session,
        }
    }
}

/// Applies the rules. They are read each time, so a setting changed during a
/// session counts for that session. Meant to outlive the agent's runs: one
/// that stops or starts again ends the session too, and that is when a screen
/// must not stay open. `interrupted`: a session was cut off a moment ago by
/// this program's own restart.
pub async fn run(
    gate: Arc<SessionGate>,
    rules: watch::Receiver<SessionRules>,
    interrupted: bool,
    lock: impl Fn(),
) {
    let mut visitor = gate.visitor();
    let mut was_here = visitor.borrow_and_update().is_some();
    let mut lock_at = interrupted.then(|| Instant::now() + LOST);
    loop {
        tokio::select! {
            changed = visitor.changed() => if changed.is_err() { return },
            _ = tokio::time::sleep(Duration::from_secs(1)), if was_here || lock_at.is_some() => {}
        }
        let here = visitor.borrow_and_update().is_some();
        let now = *rules.borrow();
        if here {
            lock_at = None;
            if let (Some(limit), Some(idle)) = (now.idle, gate.idle_for()) {
                if idle >= limit {
                    tracing::info!("session ended: nothing from its person for {} min", limit.as_secs() / 60);
                    gate.end_idle();
                }
            }
        } else if was_here {
            let wait = if gate.left_on_purpose() { LEFT } else { LOST };
            lock_at = Some(Instant::now() + wait);
        }
        if lock_at.is_some_and(|at| Instant::now() >= at) {
            lock_at = None;
            if now.lock {
                lock();
            }
        }
        was_here = here;
    }
}

/// Locks the screen of whoever is logged in here, without waiting for it.
pub fn lock_screen() {
    std::thread::spawn(lock_screen_now);
}

/// The same, done when this returns: for a program about to end.
pub fn lock_screen_now() {
    tracing::info!("session over: locking the screen");
    #[cfg(windows)]
    {
        // SAFETY: takes nothing and only asks; the lock happens later.
        if unsafe { windows_sys::Win32::System::Shutdown::LockWorkStation() } == 0 {
            tracing::warn!("could not lock the screen: {}", std::io::Error::last_os_error());
        }
    }
    #[cfg(not(windows))]
    {
        // macOS has no public call for this. With its default settings the
        // screen asks for the password as soon as it was turned off.
        #[cfg(target_os = "macos")]
        const WAYS: &[&[&str]] = &[&["pmset", "displaysleepnow"]];
        #[cfg(not(target_os = "macos"))]
        const WAYS: &[&[&str]] = &[&["loginctl", "lock-session"], &["xdg-screensaver", "lock"]];
        let done = WAYS.iter().any(|way| {
            std::process::Command::new(way[0])
                .args(&way[1..])
                .output()
                .is_ok_and(|out| out.status.success())
        });
        if !done {
            tracing::warn!("could not lock the screen: no known way worked here");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const MIN: Duration = Duration::from_secs(60);

    struct Rig {
        gate: Arc<SessionGate>,
        rules: watch::Sender<SessionRules>,
        locks: Arc<AtomicUsize>,
    }

    impl Rig {
        fn new(idle: Option<Duration>, lock: bool) -> Self {
            Self::after(false, idle, lock)
        }
        fn after(interrupted: bool, idle: Option<Duration>, lock: bool) -> Self {
            let gate = Arc::new(SessionGate::default());
            let (rules, rx) = watch::channel(SessionRules { idle, lock });
            let locks = Arc::new(AtomicUsize::new(0));
            let count = Arc::clone(&locks);
            tokio::spawn(run(Arc::clone(&gate), rx, interrupted, move || {
                count.fetch_add(1, Ordering::SeqCst);
            }));
            Self { gate, rules, locks }
        }
        async fn arrives(&self, control: bool) -> u64 {
            let g = self.gate.begin(control);
            self.gate.connected(g);
            pass(Duration::from_millis(10)).await;
            g
        }
        fn asked_to_end(&self) -> bool {
            *self.gate.end_requests().borrow() != 0
        }
        fn locked(&self) -> usize {
            self.locks.load(Ordering::SeqCst)
        }
    }

    /// In steps, so the task under test gets to run between them.
    async fn pass(d: Duration) {
        tokio::time::sleep(d).await;
    }

    #[test]
    fn the_settings_say_what_the_rules_are() {
        let off = SessionRules::from(&AppSettings::default());
        assert_eq!(off, SessionRules { idle: None, lock: false });
        let on = AppSettings {
            auto_disconnect_minutes: Some(30),
            lock_screen_after_session: true,
            ..Default::default()
        };
        assert_eq!(SessionRules::from(&on), SessionRules { idle: Some(30 * MIN), lock: true });
        // A hand-edited file must not end every session at once.
        let zero = AppSettings { auto_disconnect_minutes: Some(0), ..Default::default() };
        assert_eq!(SessionRules::from(&zero).idle, None);
    }

    #[tokio::test(start_paused = true)]
    async fn a_person_who_went_away_is_disconnected() {
        let rig = Rig::new(Some(5 * MIN), false);
        rig.arrives(true).await;
        pass(4 * MIN).await;
        assert!(!rig.asked_to_end());
        rig.gate.activity();
        pass(4 * MIN).await;
        assert!(!rig.asked_to_end(), "they did something a moment ago");
        pass(2 * MIN).await;
        assert!(rig.asked_to_end());
        assert!(rig.gate.ended_for_idleness());
    }

    #[tokio::test(start_paused = true)]
    async fn a_person_who_can_only_watch_is_never_idle() {
        let rig = Rig::new(Some(5 * MIN), false);
        rig.arrives(false).await;
        pass(60 * MIN).await;
        assert!(!rig.asked_to_end());
    }

    #[tokio::test(start_paused = true)]
    async fn getting_control_back_starts_the_count_again() {
        let rig = Rig::new(Some(5 * MIN), false);
        rig.arrives(true).await;
        rig.gate.set_paused(true);
        pass(30 * MIN).await;
        assert!(!rig.asked_to_end());
        rig.gate.set_paused(false);
        pass(4 * MIN).await;
        assert!(!rig.asked_to_end());
        pass(2 * MIN).await;
        assert!(rig.asked_to_end());
    }

    #[tokio::test(start_paused = true)]
    async fn a_limit_set_during_a_session_counts_for_it() {
        let rig = Rig::new(None, false);
        rig.arrives(true).await;
        pass(60 * MIN).await;
        assert!(!rig.asked_to_end());
        rig.rules.send_replace(SessionRules { idle: Some(5 * MIN), lock: false });
        pass(Duration::from_secs(2)).await;
        assert!(rig.asked_to_end());
    }

    #[tokio::test(start_paused = true)]
    async fn the_screen_locks_behind_someone_who_left() {
        let rig = Rig::new(None, true);
        let g = rig.arrives(true).await;
        rig.gate.hung_up(g);
        pass(Duration::from_secs(4)).await;
        assert_eq!(rig.locked(), 0, "it may be a fresh connection");
        pass(Duration::from_secs(2)).await;
        assert_eq!(rig.locked(), 1);
        pass(10 * MIN).await;
        assert_eq!(rig.locked(), 1, "once");
    }

    #[tokio::test(start_paused = true)]
    async fn ending_it_here_locks_too() {
        let rig = Rig::new(None, true);
        let g = rig.arrives(true).await;
        rig.gate.request_end();
        assert!(!rig.gate.ended_for_idleness());
        rig.gate.ended(g);
        pass(Duration::from_secs(6)).await;
        assert_eq!(rig.locked(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_fresh_connection_after_a_hang_up_meets_no_locked_screen() {
        let rig = Rig::new(None, true);
        let g = rig.arrives(true).await;
        rig.gate.hung_up(g);
        pass(Duration::from_secs(3)).await;
        rig.arrives(true).await;
        pass(10 * MIN).await;
        assert_eq!(rig.locked(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_host_that_stopped_under_a_session_still_locks() {
        let rig = Rig::new(None, true);
        rig.arrives(true).await;
        // What the agent's run leaves behind when it ends (a new password,
        // another server).
        rig.gate.clear();
        pass(30 * Duration::from_secs(1)).await;
        assert_eq!(rig.locked(), 0, "they may come back to the new run");
        pass(MIN).await;
        assert_eq!(rig.locked(), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_cut_off_by_our_own_restart_is_locked_behind() {
        let rig = Rig::after(true, None, true);
        pass(2 * MIN).await;
        assert_eq!(rig.locked(), 1);
        let back = Rig::after(true, None, true);
        pass(10 * Duration::from_secs(1)).await;
        back.arrives(true).await;
        pass(10 * MIN).await;
        assert_eq!(back.locked(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn a_lost_connection_that_returns_meets_no_locked_screen() {
        let rig = Rig::new(None, true);
        let g = rig.arrives(true).await;
        rig.gate.ended(g);
        pass(30 * Duration::from_secs(1)).await;
        assert_eq!(rig.locked(), 0);
        let again = rig.arrives(true).await;
        pass(10 * MIN).await;
        assert_eq!(rig.locked(), 0);
        rig.gate.ended(again);
        pass(2 * MIN).await;
        assert_eq!(rig.locked(), 1, "this time nobody came back");
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_locks_unless_asked_for() {
        let rig = Rig::new(None, false);
        let g = rig.arrives(true).await;
        rig.gate.hung_up(g);
        pass(5 * MIN).await;
        assert_eq!(rig.locked(), 0);
    }
}
