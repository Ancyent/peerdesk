//! Whether a viewer session is live, for the updater (which must not swap the
//! binary mid-session) and the status file.
//!
//! Every peer connection takes a new generation. Only the newest one may mark
//! a session live, and a connection may only end the session it started, so a
//! late `Closed`/`Failed` from a replaced connection cannot clear the flag of
//! the viewer that replaced it.

use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Default)]
pub struct SessionGate {
    /// The newest generation handed out (0 = none yet).
    latest: AtomicU64,
    /// The generation whose connection is up (0 = no live session).
    active: AtomicU64,
}

impl SessionGate {
    /// A new peer connection's generation.
    pub fn begin(&self) -> u64 {
        self.latest.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// The connection of generation `generation` is up.
    pub fn connected(&self, generation: u64) {
        if self.latest.load(Ordering::SeqCst) == generation {
            self.active.fetch_max(generation, Ordering::SeqCst);
        }
    }

    /// The connection of generation `generation` ended; clears the flag only
    /// if that connection is the live session.
    pub fn ended(&self, generation: u64) {
        let _ = self
            .active
            .compare_exchange(generation, 0, Ordering::SeqCst, Ordering::SeqCst);
    }

    /// No session survives: a peer torn down without `close()`, or the run ending.
    pub fn clear(&self) {
        self.active.store(0, Ordering::SeqCst);
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::SeqCst) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::SessionGate;

    #[test]
    fn a_session_is_live_between_connected_and_ended() {
        let g = SessionGate::default();
        let a = g.begin();
        assert!(!g.is_active());
        g.connected(a);
        assert!(g.is_active());
        g.ended(a);
        assert!(!g.is_active());
    }

    #[test]
    fn a_late_end_from_a_replaced_connection_keeps_the_new_session() {
        let g = SessionGate::default();
        let old = g.begin();
        g.connected(old);
        let new = g.begin();
        g.connected(new);
        g.ended(old); // the replaced peer's Closed arrives late
        assert!(g.is_active());
        g.ended(new);
        assert!(!g.is_active());
    }

    #[test]
    fn a_replaced_connection_cannot_mark_a_session_live() {
        let g = SessionGate::default();
        let old = g.begin();
        let _new = g.begin();
        g.connected(old);
        assert!(!g.is_active());
    }

    #[test]
    fn clear_ends_any_session() {
        let g = SessionGate::default();
        let a = g.begin();
        g.connected(a);
        g.clear();
        assert!(!g.is_active());
    }
}
