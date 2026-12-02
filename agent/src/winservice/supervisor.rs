//! Pure decision logic for the Windows service loop: restart backoff and
//! console-session change handling. No Windows APIs; testable anywhere.

use std::time::Duration;

const BACKOFF_START: Duration = Duration::from_secs(1);
const BACKOFF_MAX: Duration = Duration::from_secs(30);
const STABLE_UPTIME: Duration = Duration::from_secs(60);

/// Exponential restart delay: 1s, 2s, 4s ... capped at 30s; a helper that
/// stayed up for at least 60s resets it.
#[derive(Debug)]
pub struct Backoff {
    next: Duration,
}

impl Backoff {
    pub fn new() -> Self {
        Self { next: BACKOFF_START }
    }

    /// Delay before relaunching after a helper exit with the given uptime.
    pub fn on_exit(&mut self, uptime: Duration) -> Duration {
        if uptime >= STABLE_UPTIME {
            self.next = BACKOFF_START;
        }
        let delay = self.next;
        self.next = (self.next * 2).min(BACKOFF_MAX);
        delay
    }
}

impl Default for Backoff {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    HelperExited { uptime: Duration },
    SessionChanged,
    /// Result of polling the active console session; `None` when there is none.
    ConsoleSession(Option<u32>),
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Launch { session: u32 },
    Wait(Duration),
    TerminateThenLaunch { session: u32 },
    TerminateAndExit,
}

#[derive(Debug, Default)]
pub struct Supervisor {
    running: Option<u32>,
    session_change_pending: bool,
    backoff: Backoff,
}

impl Supervisor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle(&mut self, ev: Event) -> Action {
        match ev {
            Event::Stop => Action::TerminateAndExit,
            Event::SessionChanged => {
                self.session_change_pending = true;
                Action::Wait(Duration::ZERO)
            }
            Event::HelperExited { uptime } => {
                self.running = None;
                Action::Wait(self.backoff.on_exit(uptime))
            }
            Event::ConsoleSession(None) => Action::Wait(Duration::from_millis(500)),
            Event::ConsoleSession(Some(session)) => match self.running {
                None => {
                    // A fresh launch already targets the current session.
                    self.session_change_pending = false;
                    self.running = Some(session);
                    Action::Launch { session }
                }
                Some(cur) if self.session_change_pending || cur != session => {
                    self.session_change_pending = false;
                    self.running = Some(session);
                    Action::TerminateThenLaunch { session }
                }
                Some(_) => Action::Wait(Duration::from_secs(1)),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: fn(u64) -> Duration = Duration::from_secs;

    #[test]
    fn backoff_sequence() {
        let mut b = Backoff::new();
        let got: Vec<_> = (0..7).map(|_| b.on_exit(S(1))).collect();
        assert_eq!(got, vec![S(1), S(2), S(4), S(8), S(16), S(30), S(30)]);
    }

    #[test]
    fn backoff_resets_after_60s_up() {
        let mut b = Backoff::new();
        b.on_exit(S(1));
        b.on_exit(S(1));
        b.on_exit(S(1));
        assert_eq!(b.on_exit(S(60)), S(1));
        assert_eq!(b.on_exit(S(1)), S(2));
    }

    #[test]
    fn session_change_terminates_old_before_launch() {
        let mut s = Supervisor::new();
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Launch { session: 1 });
        assert_eq!(s.handle(Event::SessionChanged), Action::Wait(Duration::ZERO));
        assert_eq!(
            s.handle(Event::ConsoleSession(Some(2))),
            Action::TerminateThenLaunch { session: 2 }
        );
    }

    #[test]
    fn no_console_session_waits() {
        let mut s = Supervisor::new();
        assert_eq!(s.handle(Event::ConsoleSession(None)), Action::Wait(Duration::from_millis(500)));
    }

    #[test]
    fn stop_terminates() {
        let mut s = Supervisor::new();
        assert_eq!(s.handle(Event::Stop), Action::TerminateAndExit);
    }

    #[test]
    fn launches_when_idle() {
        let mut s = Supervisor::new();
        assert_eq!(s.handle(Event::ConsoleSession(Some(3))), Action::Launch { session: 3 });
    }

    #[test]
    fn steady_state_polls_every_second() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(1)));
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Wait(S(1)));
    }

    #[test]
    fn different_session_without_event_terminates_then_launches() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(1)));
        assert_eq!(
            s.handle(Event::ConsoleSession(Some(2))),
            Action::TerminateThenLaunch { session: 2 }
        );
        assert_eq!(s.handle(Event::ConsoleSession(Some(2))), Action::Wait(S(1)));
    }

    #[test]
    fn helper_exit_backs_off_then_relaunches() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(1)));
        assert_eq!(s.handle(Event::HelperExited { uptime: S(1) }), Action::Wait(S(1)));
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Launch { session: 1 });
    }

    #[test]
    fn pending_change_clears_after_one_relaunch() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(1)));
        s.handle(Event::SessionChanged);
        s.handle(Event::ConsoleSession(Some(1)));
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Wait(S(1)));
    }

    #[test]
    fn stale_pending_does_not_kill_fresh_launch() {
        let mut s = Supervisor::new();
        assert_eq!(s.handle(Event::SessionChanged), Action::Wait(Duration::ZERO));
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Launch { session: 1 });
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Wait(S(1)));
    }

    #[test]
    fn backoff_not_reset_at_59s() {
        let mut b = Backoff::new();
        b.on_exit(S(1));
        b.on_exit(S(1));
        assert_eq!(b.on_exit(S(59)), S(4));
    }
}
