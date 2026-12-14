//! The live viewer session: whether there is one, who it is, and what the
//! person at this machine decided about it.
//!
//! Every peer connection takes a new generation. Only the newest one may mark
//! a session live, and a connection may only end the session it started, so a
//! late `Closed`/`Failed` from a replaced connection cannot clear the session
//! of the viewer that replaced it.

use crate::history::{Entry, History, Outcome};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::watch;
use tokio::time::Instant as Clock;

/// Control taken back stays taken back for whoever is let in without asking
/// next, most likely the same person after their connection dropped. Longer
/// than a viewer keeps trying by itself; short enough that an owner who
/// connects again later is not left only watching.
const STAYS_PAUSED: Duration = Duration::from_secs(120);

/// Who a session is for, from the server.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Who {
    pub remote_ip: String,
    /// The account's name. `None`: not signed in, or a server older than this.
    pub name: Option<String>,
}

/// What this machine shows about a live session. Public: it goes into the
/// service's status.json.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Visitor {
    pub remote_ip: String,
    #[serde(default)]
    pub name: Option<String>,
    /// Unix seconds.
    pub since: u64,
    /// The host's settings let them use the mouse and keyboard.
    pub control: bool,
    /// Someone here took control back: they only watch until it is given again.
    pub paused: bool,
}

/// How someone was let in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LetIn {
    /// The person here chose between control and only watching.
    Asked { watch_only: bool },
    /// Nobody was asked, so what they decided about control before still holds.
    Automatic,
}

/// Let in, but not here yet: the server still has to link the two.
#[derive(Debug)]
struct Admitted {
    viewer_id: String,
    who: Who,
    how: LetIn,
}

#[derive(Debug, Default)]
struct Inner {
    /// The newest generation handed out (0 = none yet).
    latest: u64,
    /// The generation whose connection is up (0 = no live session).
    active: u64,
    admitted: Option<Admitted>,
    /// For the next connection: whom the server linked last, and to only watch?
    expected: Who,
    expected_viewer: Option<String>,
    expected_paused: bool,
    /// The newest generation's.
    who: Who,
    viewer: Option<String>,
    control: bool,
    /// When a session ended with its control taken back.
    left_paused: Option<Instant>,
    /// Whose session the person here ended last.
    ended: Option<Option<String>>,
    started: Option<Instant>,
    /// The last thing the person connected did here.
    last_activity: Option<Clock>,
    /// The last session was closed, here or there, rather than lost.
    left_on_purpose: bool,
    /// See [`SessionGate::ended_for_idleness`].
    idled_out: bool,
    history: Option<History>,
}

#[derive(Debug)]
pub struct SessionGate {
    inner: Mutex<Inner>,
    /// Read for every input event.
    paused: AtomicBool,
    /// The live session is being ended: nothing more from its viewer counts.
    ending: AtomicBool,
    visitor: watch::Sender<Option<Visitor>>,
    /// Where the viewer points, when it has a pointer of its own.
    pointer: watch::Sender<Option<(i32, i32)>>,
    /// The generation someone here asked to end.
    end: watch::Sender<u64>,
}

impl Default for SessionGate {
    fn default() -> Self {
        Self {
            inner: Mutex::default(),
            paused: AtomicBool::new(false),
            ending: AtomicBool::new(false),
            visitor: watch::channel(None).0,
            pointer: watch::channel(None).0,
            end: watch::channel(0).0,
        }
    }
}

impl SessionGate {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Where finished and refused sessions are remembered.
    pub fn keep_history(&self, history: History) {
        self.lock().history = Some(history);
    }

    /// Someone was let in. They count from [`Self::joined`]: until then the
    /// viewer before them is still the one a connection would come from.
    pub fn let_in(&self, viewer_id: String, who: Who, how: LetIn) {
        self.lock().admitted = Some(Admitted { viewer_id, who, how });
    }

    /// The server linked this viewer: the next connection is theirs.
    pub fn joined(&self, viewer_id: &str) {
        let mut g = self.lock();
        let Some(a) = g.admitted.take_if(|a| a.viewer_id == viewer_id) else { return };
        g.expected_paused = match a.how {
            LetIn::Asked { watch_only } => watch_only,
            LetIn::Automatic => {
                (g.active != 0 && self.is_paused())
                    || g.left_paused.is_some_and(|at| at.elapsed() < STAYS_PAUSED)
            }
        };
        g.expected = a.who;
        g.expected_viewer = Some(a.viewer_id);
    }

    /// Whether a connection may begin. Not for a viewer whose session was ended
    /// here: they have to ask again.
    pub fn may_begin(&self) -> bool {
        let g = self.lock();
        g.ended.as_ref() != Some(&g.expected_viewer)
    }

    /// Whether `viewer_id` had the session that was ended here. Their program
    /// coming back by itself did not hear that.
    pub fn was_ended(&self, viewer_id: &str) -> bool {
        self.lock().ended.as_ref().is_some_and(|v| v.as_deref() == Some(viewer_id))
    }

    /// Someone was not let in.
    pub fn refused(&self, who: Who, outcome: Outcome) {
        if let Some(h) = &self.lock().history {
            h.add(Entry { at: now(), remote_ip: who.remote_ip, name: who.name, outcome, control: false, seconds: None });
        }
    }

    /// Whether the next connection starts with control taken back.
    pub fn starts_paused(&self) -> bool {
        self.lock().expected_paused
    }

    /// A new peer connection's generation. `control`: the host's settings let
    /// this session use the mouse and keyboard.
    pub fn begin(&self, control: bool) -> u64 {
        let mut g = self.lock();
        g.latest += 1;
        g.who = g.expected.clone();
        g.viewer = g.expected_viewer.clone();
        g.control = control;
        self.paused.store(g.expected_paused, Ordering::SeqCst);
        self.ending.store(false, Ordering::SeqCst);
        g.latest
    }

    /// The connection of generation `generation` is up.
    pub fn connected(&self, generation: u64) {
        let mut g = self.lock();
        if g.latest != generation || g.active == generation {
            return;
        }
        self.finish(&mut g);
        g.active = generation;
        g.started = Some(Instant::now());
        g.last_activity = Some(Clock::now());
        g.left_paused = None;
        let v = Visitor {
            remote_ip: g.who.remote_ip.clone(),
            name: g.who.name.clone(),
            since: now(),
            control: g.control,
            paused: self.is_paused(),
        };
        if let Some(h) = &g.history {
            h.add(Entry {
                at: v.since,
                remote_ip: v.remote_ip.clone(),
                name: v.name.clone(),
                outcome: Outcome::Connected,
                control: v.control && !v.paused,
                seconds: None,
            });
        }
        self.visitor.send_replace(Some(v));
    }

    /// The connection of generation `generation` ended; does something only if
    /// that connection is the live session.
    pub fn ended(&self, generation: u64) {
        let mut g = self.lock();
        if g.active == generation {
            self.finish(&mut g);
        }
    }

    /// Like [`Self::ended`], when the viewer closed it rather than vanished.
    pub fn hung_up(&self, generation: u64) {
        let mut g = self.lock();
        if g.active == generation {
            self.finish(&mut g);
            g.left_on_purpose = true;
        }
    }

    /// Whether the last session was closed by someone. A lost one may return.
    pub fn left_on_purpose(&self) -> bool {
        self.lock().left_on_purpose
    }

    /// The person connected did something here.
    pub fn activity(&self) {
        self.lock().last_activity = Some(Clock::now());
    }

    /// How long the person connected has done nothing. `None` with nobody
    /// here, and for someone who can only watch: they have nothing to do.
    pub fn idle_for(&self) -> Option<Duration> {
        let g = self.lock();
        (g.active != 0 && g.control && !self.is_paused())
            .then(|| g.last_activity.map(|at| at.elapsed()))
            .flatten()
    }

    /// No session survives: a peer torn down without `close()`, or the run ending.
    pub fn clear(&self) {
        self.finish(&mut self.lock());
    }

    fn finish(&self, g: &mut Inner) {
        if g.active == 0 {
            return;
        }
        g.active = 0;
        g.left_on_purpose = self.ending.load(Ordering::SeqCst);
        if self.is_paused() {
            g.left_paused = Some(Instant::now());
        }
        let seconds = g.started.take().map_or(0, |s| s.elapsed().as_secs());
        if let (Some(v), Some(h)) = (self.visitor.send_replace(None), &g.history) {
            h.finish(v.since, seconds);
        }
    }

    pub fn is_active(&self) -> bool {
        self.lock().active != 0
    }

    /// Who is connected now, and every change of it.
    pub fn visitor(&self) -> watch::Receiver<Option<Visitor>> {
        self.visitor.subscribe()
    }

    /// Nothing the viewer presses or types may reach this machine now.
    pub fn input_held(&self) -> bool {
        self.is_paused() || self.ending.load(Ordering::SeqCst)
    }

    /// Where the viewer points, in the units the system moves its pointer by.
    pub fn show_pointer(&self, at: Option<(i32, i32)>) {
        self.pointer.send_if_modified(|p| std::mem::replace(p, at) != at);
    }

    pub fn pointer(&self) -> watch::Receiver<Option<(i32, i32)>> {
        self.pointer.subscribe()
    }

    /// Their mouse and keyboard are ignored.
    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    /// Take control back, or give it again. Nothing happens with nobody here.
    pub fn set_paused(&self, paused: bool) {
        let mut g = self.lock();
        if g.active == 0 {
            return;
        }
        // The same viewer may open a fresh connection without asking again.
        g.expected_paused = paused;
        g.last_activity = Some(Clock::now());
        self.paused.store(paused, Ordering::SeqCst);
        self.visitor.send_if_modified(|v| match v {
            Some(v) if v.paused != paused => {
                v.paused = paused;
                true
            }
            _ => false,
        });
    }

    /// End the live session. Its connection waits for this (`end_requests`).
    pub fn request_end(&self) {
        self.end_it(false);
    }

    /// The same when nobody asked: nothing was done in it for too long.
    pub fn end_idle(&self) {
        self.end_it(true);
    }

    /// Whether the session being ended ends because nothing was done in it.
    pub fn ended_for_idleness(&self) -> bool {
        self.lock().idled_out
    }

    fn end_it(&self, idle: bool) {
        let mut g = self.lock();
        if g.active != 0 {
            g.idled_out = idle;
            g.ended = Some(g.viewer.clone());
            self.ending.store(true, Ordering::SeqCst);
            self.end.send_replace(g.active);
        }
    }

    /// Carries the generation that should end.
    pub fn end_requests(&self) -> watch::Receiver<u64> {
        self.end.subscribe()
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn who(ip: &str) -> Who {
        Who { remote_ip: ip.into(), name: Some("Mara".into()) }
    }
    /// Let in, linked by the server, and connected.
    fn arrives(g: &SessionGate, id: &str, who: Who, how: LetIn) -> u64 {
        g.let_in(id.into(), who, how);
        g.joined(id);
        let generation = g.begin(true);
        g.connected(generation);
        generation
    }
    const CONTROL: LetIn = LetIn::Asked { watch_only: false };
    fn live(g: &SessionGate) -> Option<Visitor> {
        g.visitor().borrow().clone()
    }

    #[test]
    fn a_session_is_live_between_connected_and_ended() {
        let g = SessionGate::default();
        let a = g.begin(true);
        assert!(!g.is_active());
        g.connected(a);
        assert!(g.is_active());
        g.ended(a);
        assert!(!g.is_active());
    }

    #[test]
    fn a_late_end_from_a_replaced_connection_keeps_the_new_session() {
        let g = SessionGate::default();
        let old = g.begin(true);
        g.connected(old);
        let new = g.begin(true);
        g.connected(new);
        g.ended(old); // the replaced peer's Closed arrives late
        assert!(g.is_active());
        g.ended(new);
        assert!(!g.is_active());
    }

    #[test]
    fn a_replaced_connection_cannot_mark_a_session_live() {
        let g = SessionGate::default();
        let old = g.begin(true);
        let _new = g.begin(true);
        g.connected(old);
        assert!(!g.is_active());
    }

    #[test]
    fn clear_ends_any_session() {
        let g = SessionGate::default();
        let a = g.begin(true);
        g.connected(a);
        g.clear();
        assert!(!g.is_active());
        assert_eq!(live(&g), None);
    }

    #[test]
    fn the_visitor_is_the_person_who_was_let_in() {
        let g = SessionGate::default();
        g.let_in("a".into(), who("203.0.113.24"), CONTROL);
        g.joined("a");
        let a = g.begin(true);
        assert_eq!(live(&g), None);
        g.connected(a);
        let v = live(&g).unwrap();
        assert_eq!((v.remote_ip.as_str(), v.name.as_deref(), v.control, v.paused), ("203.0.113.24", Some("Mara"), true, false));
        // A connection that recovered is the same session, from the same time.
        g.connected(a);
        assert_eq!(live(&g), Some(v));
        g.ended(a);
        assert_eq!(live(&g), None);
    }

    #[test]
    fn control_taken_back_stays_so_until_someone_here_decides() {
        let g = SessionGate::default();
        let a = arrives(&g, "a", who("203.0.113.24"), CONTROL);
        g.set_paused(true);
        assert!(g.is_paused() && live(&g).unwrap().paused);
        g.ended(a);
        // Back by themselves, from another network and before their name is known.
        let b = arrives(&g, "b", Who { remote_ip: "198.51.100.7".into(), name: None }, LetIn::Automatic);
        assert!(g.is_paused() && live(&g).unwrap().paused);
        // Again while the old connection still counts as live.
        let c = arrives(&g, "c", who("203.0.113.24"), LetIn::Automatic);
        assert!(g.is_paused());
        g.ended(b);
        g.ended(c);
        // Asked again, and answered with control.
        arrives(&g, "d", who("203.0.113.24"), CONTROL);
        assert!(!g.is_paused());
    }

    #[test]
    fn someone_let_in_who_never_came_changes_nothing() {
        let g = SessionGate::default();
        arrives(&g, "a", who("203.0.113.24"), CONTROL);
        g.set_paused(true);
        g.let_in("b".into(), Who { remote_ip: "198.51.100.7".into(), name: Some("Bo".into()) }, CONTROL);
        g.joined("somebody else");
        // The first viewer opens a fresh connection.
        g.connected(g.begin(true));
        let v = live(&g).unwrap();
        assert_eq!((v.name.as_deref(), v.paused), (Some("Mara"), true));
    }

    #[test]
    fn an_ended_session_stays_ended_until_they_are_let_in_again() {
        let g = SessionGate::default();
        assert!(g.may_begin());
        let a = arrives(&g, "a", who("203.0.113.24"), CONTROL);
        g.request_end();
        assert!(g.input_held() && !g.is_paused());
        assert!(!g.may_begin());
        g.ended(a);
        assert!(!g.may_begin());
        assert!(g.was_ended("a") && !g.was_ended("b"));
        arrives(&g, "b", who("203.0.113.24"), CONTROL);
        assert!(g.may_begin() && !g.input_held());
    }

    #[test]
    fn control_given_again_stays_given_on_a_fresh_connection() {
        let g = SessionGate::default();
        arrives(&g, "a", who("203.0.113.24"), LetIn::Asked { watch_only: true });
        assert!(g.is_paused());
        g.set_paused(false);
        // A new offer from the same viewer, without asking again.
        let b = g.begin(true);
        g.connected(b);
        assert!(!g.is_paused());
    }

    #[test]
    fn only_the_live_session_can_be_asked_to_end() {
        let g = SessionGate::default();
        let rx = g.end_requests();
        g.request_end();
        assert_eq!(*rx.borrow(), 0);
        g.begin(true);
        let b = g.begin(true);
        g.connected(b);
        g.request_end();
        assert_eq!(*rx.borrow(), b);
    }

    #[test]
    fn sessions_and_refusals_are_remembered() {
        let dir = tempfile::tempdir().unwrap();
        let g = SessionGate::default();
        g.keep_history(History::new(dir.path(), false));
        g.let_in("a".into(), who("203.0.113.24"), CONTROL);
        g.joined("a");
        let a = g.begin(false);
        g.connected(a);
        g.ended(a);
        g.refused(who("198.51.100.80"), Outcome::Declined);
        let all = crate::history::read(&dir.path().join(crate::history::FILE));
        assert_eq!(all.len(), 2);
        assert_eq!((all[0].remote_ip.as_str(), all[0].outcome), ("198.51.100.80", Outcome::Declined));
        assert_eq!((all[1].outcome, all[1].control, all[1].seconds), (Outcome::Connected, false, Some(0)));
    }
}
