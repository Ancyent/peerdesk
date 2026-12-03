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

/// `WTS_CONNECTSTATE_CLASS` values a helper may be launched into:
/// `WTSActive` (0) and `WTSConnected` (1, the sign-in screen).
pub fn session_usable(connect_state: i32) -> bool {
    connect_state == 0 || connect_state == 1
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Event {
    /// `logoff_kill`: the exit code was `DBG_TERMINATE_PROCESS`
    /// ([`LOGOFF_KILL_CODE`]), which is how Windows ends the processes of a
    /// session being logged off. The logoff notification can arrive about a
    /// second later, so this marks the session as ending right away.
    HelperExited { uptime: Duration, logoff_kill: bool },
    SessionChanged,
    /// The session was logged off. Right after a sign-out the console still
    /// reports this (dying) session for about a second; never launch into it.
    SessionEnded(u32),
    /// A logon or console connect for this session: it is live again.
    SessionStarted(u32),
    /// Result of polling the active console session; `None` when there is none.
    ConsoleSession(Option<u32>),
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Launch { session: u32 },
    Wait(Duration),
    TerminateThenLaunch { session: u32 },
    /// Stop the helper (its session is ending), then re-poll at once.
    Terminate,
    TerminateAndExit,
}

/// Re-poll interval while the console still reports a logged-off session.
const ENDED_POLL: Duration = Duration::from_millis(250);
/// Give up on an "ended" mark after this many polls (10 s) still seeing that
/// session, so a wrong guess cannot leave the console without a helper.
const ENDED_MAX_POLLS: u32 = 40;
/// `DBG_TERMINATE_PROCESS`: exit code of processes killed at session logoff.
pub const LOGOFF_KILL_CODE: u32 = 0x4001_0004;

/// A session-change notification only triggers an immediate re-poll; the
/// helper is restarted only when the polled console session id differs from
/// the one it runs in. (On Win10 the sign-in session becomes the user's
/// session at logon, and the SYSTEM helper survives it.)
#[derive(Debug, Default)]
pub struct Supervisor {
    running: Option<u32>,
    /// The last session reported logged off, until it is live again or the
    /// console moves to another session.
    ended: Option<u32>,
    /// Polls left before the `ended` mark is dropped.
    ended_polls: u32,
    backoff: Backoff,
}

impl Supervisor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle(&mut self, ev: Event) -> Action {
        match ev {
            Event::Stop => Action::TerminateAndExit,
            Event::SessionChanged => Action::Wait(Duration::ZERO),
            Event::SessionEnded(id) => {
                self.mark_ended(id);
                if self.running == Some(id) {
                    self.running = None;
                    Action::Terminate
                } else {
                    Action::Wait(Duration::ZERO)
                }
            }
            Event::SessionStarted(id) => {
                if self.ended == Some(id) {
                    self.ended = None;
                }
                Action::Wait(Duration::ZERO)
            }
            Event::ConsoleSession(Some(session))
                if self.ended == Some(session) && self.ended_polls > 0 =>
            {
                self.ended_polls -= 1;
                Action::Wait(ENDED_POLL)
            }
            Event::HelperExited { uptime, logoff_kill } => {
                if let (true, Some(id)) = (logoff_kill, self.running) {
                    self.mark_ended(id);
                }
                self.running = None;
                Action::Wait(self.backoff.on_exit(uptime))
            }
            Event::ConsoleSession(None) => Action::Wait(Duration::from_millis(500)),
            Event::ConsoleSession(Some(session)) => {
                self.ended = None;
                self.on_console(session)
            }
        }
    }

    fn mark_ended(&mut self, id: u32) {
        if self.ended != Some(id) {
            self.ended = Some(id);
            self.ended_polls = ENDED_MAX_POLLS;
        }
    }

    fn on_console(&mut self, session: u32) -> Action {
        match self.running {
            None => {
                self.running = Some(session);
                Action::Launch { session }
            }
            Some(cur) if cur != session => {
                self.running = Some(session);
                Action::TerminateThenLaunch { session }
            }
            Some(_) => Action::Wait(Duration::from_secs(1)),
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
        assert_eq!(s.handle(Event::HelperExited { uptime: S(1), logoff_kill: false }), Action::Wait(S(1)));
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Launch { session: 1 });
    }

    #[test]
    fn session_change_same_id_does_not_restart() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(1)));
        assert_eq!(s.handle(Event::SessionChanged), Action::Wait(Duration::ZERO));
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Wait(S(1)));
    }

    #[test]
    fn session_change_before_launch_does_not_kill_fresh_launch() {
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

    #[test]
    fn usable_states_are_active_and_connected() {
        assert!(session_usable(0)); // WTSActive
        assert!(session_usable(1)); // WTSConnected (sign-in screen)
        for state in [2, 3, 4, 5, 6, 7, 8, 9] {
            assert!(!session_usable(state), "state {state}");
        }
    }

    #[test]
    fn never_launches_into_a_logged_off_session() {
        // Sign-out: the helper dies with the session, the logoff arrives, and
        // the console still reports the dying session for a while.
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(5)));
        let exit = Event::HelperExited { uptime: S(12), logoff_kill: false };
        assert_eq!(s.handle(exit), Action::Wait(S(1)));
        assert_eq!(s.handle(Event::SessionEnded(5)), Action::Wait(Duration::ZERO));
        assert_eq!(s.handle(Event::ConsoleSession(Some(5))), Action::Wait(ENDED_POLL));
        assert_eq!(s.handle(Event::ConsoleSession(Some(5))), Action::Wait(ENDED_POLL));
        assert_eq!(s.handle(Event::ConsoleSession(Some(6))), Action::Launch { session: 6 });
        assert_eq!(s.handle(Event::ConsoleSession(Some(6))), Action::Wait(S(1)));
    }

    #[test]
    fn logoff_of_the_helper_session_terminates_it() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(5)));
        assert_eq!(s.handle(Event::SessionEnded(5)), Action::Terminate);
        assert_eq!(s.handle(Event::ConsoleSession(Some(5))), Action::Wait(ENDED_POLL));
        assert_eq!(s.handle(Event::ConsoleSession(Some(6))), Action::Launch { session: 6 });
    }

    #[test]
    fn logoff_of_another_session_keeps_the_helper() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(1)));
        assert_eq!(s.handle(Event::SessionEnded(3)), Action::Wait(Duration::ZERO));
        assert_eq!(s.handle(Event::ConsoleSession(Some(1))), Action::Wait(S(1)));
    }

    #[test]
    fn logon_revives_an_ended_session_id() {
        let mut s = Supervisor::new();
        s.handle(Event::SessionEnded(5));
        assert_eq!(s.handle(Event::ConsoleSession(Some(5))), Action::Wait(ENDED_POLL));
        assert_eq!(s.handle(Event::SessionStarted(5)), Action::Wait(Duration::ZERO));
        assert_eq!(s.handle(Event::ConsoleSession(Some(5))), Action::Launch { session: 5 });
    }

    #[test]
    fn logoff_kill_blocks_the_session_before_the_logoff_event() {
        // The backoff re-poll can come before the logoff notification.
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(6)));
        let exit = Event::HelperExited { uptime: S(170), logoff_kill: true };
        assert_eq!(s.handle(exit), Action::Wait(S(1)));
        assert_eq!(s.handle(Event::ConsoleSession(Some(6))), Action::Wait(ENDED_POLL));
        assert_eq!(s.handle(Event::SessionEnded(6)), Action::Wait(Duration::ZERO));
        assert_eq!(s.handle(Event::ConsoleSession(Some(6))), Action::Wait(ENDED_POLL));
        assert_eq!(s.handle(Event::ConsoleSession(Some(7))), Action::Launch { session: 7 });
    }

    #[test]
    fn ended_mark_expires_if_the_session_lives_on() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(4)));
        s.handle(Event::HelperExited { uptime: S(5), logoff_kill: true });
        for _ in 0..ENDED_MAX_POLLS {
            assert_eq!(s.handle(Event::ConsoleSession(Some(4))), Action::Wait(ENDED_POLL));
        }
        assert_eq!(s.handle(Event::ConsoleSession(Some(4))), Action::Launch { session: 4 });
    }

    #[test]
    fn plain_crash_relaunches_into_the_same_session() {
        let mut s = Supervisor::new();
        s.handle(Event::ConsoleSession(Some(4)));
        s.handle(Event::HelperExited { uptime: S(5), logoff_kill: false });
        assert_eq!(s.handle(Event::ConsoleSession(Some(4))), Action::Launch { session: 4 });
    }
}
