//! Two people, one mouse pointer: no system here has a second one. A viewer
//! that asks for a pointer of its own leaves the one on this screen alone while
//! it only moves. The pointer is borrowed for what needs it (a click, a drag, a
//! turn of the wheel, a look at what shows under a resting pointer) and then
//! put back where it was.
//!
//! Only the rules are here; [`Hand`] does the moving.

use std::time::{Duration, Instant};

pub type Point = (i32, i32);

/// The real pointer.
pub trait Hand {
    fn at(&self) -> Option<Point>;
    /// To where the viewer points, as a mouse would get there.
    fn go(&mut self, to: Point);
    /// To where the person here had it.
    fn put_back(&mut self, to: Point);
}

/// Kept this long after a click or a turn of the wheel: the second click of two
/// must find it, and so must a menu that opens under it.
const GRACE: Duration = Duration::from_millis(300);
/// A viewer's pointer that rests this long wants to see what shows under it.
const REST: Duration = Duration::from_secs(2);
/// How long it gets to look.
const LOOK: Duration = Duration::from_secs(3);
/// Never taken for a look from someone who is using it.
const IDLE: Duration = Duration::from_secs(1);
/// How often [`OwnPointer::tick`] is due while [`OwnPointer::waits`].
pub const TICK: Duration = Duration::from_millis(50);
/// Less than this is rounding, not a hand on the mouse.
const STILL: i32 = 2;

#[derive(Debug)]
struct Borrowed {
    /// Where the person here had it.
    home: Point,
    /// Where it was left, to see whether they moved it since.
    left: Point,
    /// Until then; `None` while a button is down.
    until: Option<Instant>,
    looking: bool,
}

#[derive(Debug, Default)]
pub struct OwnPointer {
    on: bool,
    /// Where the viewer points. `None` while it points at nothing here.
    spot: Option<Point>,
    borrowed: Option<Borrowed>,
    /// Since when the viewer's pointer rests, until it had its look.
    resting: Option<Instant>,
    /// Where the person here was last seen to have theirs, and since when.
    theirs: Option<(Point, Instant)>,
}

impl OwnPointer {
    pub fn is_on(&self) -> bool {
        self.on
    }

    pub fn set(&mut self, on: bool, hand: &mut dyn Hand) {
        self.give_back(hand);
        *self = Self { on, ..Self::default() };
    }

    /// Where to draw the viewer's pointer, if it has one of its own.
    pub fn spot(&self) -> Option<Point> {
        self.spot.filter(|_| self.on)
    }

    /// Something is to happen by itself: call [`Self::tick`].
    pub fn waits(&self) -> bool {
        self.on && (self.borrowed.as_ref().is_some_and(|b| b.until.is_some()) || self.resting.is_some())
    }

    pub fn moved(&mut self, to: Point, now: Instant, hand: &mut dyn Hand) {
        // A mouse also reports moves that go nowhere.
        if self.spot == Some(to) {
            return;
        }
        self.spot = Some(to);
        self.resting = Some(now);
        match &mut self.borrowed {
            Some(b) if b.until.is_none() => {
                hand.go(to);
                b.left = hand.at().unwrap_or(to);
            }
            Some(b) if b.looking => self.give_back(hand),
            _ => {}
        }
    }

    /// The viewer's pointer left this screen. A drag goes on: its end comes.
    pub fn left(&mut self, hand: &mut dyn Hand) {
        if self.borrowed.as_ref().is_some_and(|b| b.until.is_none()) {
            return;
        }
        self.give_back(hand);
        self.spot = None;
        self.resting = None;
    }

    /// Before a button goes down, or the wheel turns.
    pub fn take(&mut self, hand: &mut dyn Hand) {
        self.resting = None;
        self.borrow(None, false, hand);
    }

    /// After the last button came up, or the wheel turned.
    pub fn done(&mut self, now: Instant) {
        if let Some(b) = &mut self.borrowed {
            b.until = Some(now + GRACE);
        }
    }

    pub fn tick(&mut self, now: Instant, hand: &mut dyn Hand) {
        if let Some(b) = &self.borrowed {
            let Some(until) = b.until else { return };
            let wanted_back = b.looking && hand.at().is_some_and(|at| apart(at, b.left) != (0, 0));
            if now >= until || wanted_back {
                self.give_back(hand);
            }
            return;
        }
        let Some(at) = hand.at() else { return };
        if self.theirs.is_none_or(|(was, _)| apart(at, was) != (0, 0)) {
            self.theirs = Some((at, now));
        }
        let idle = self.theirs.is_some_and(|(_, since)| now.duration_since(since) >= IDLE);
        if idle && self.resting.is_some_and(|since| now.duration_since(since) >= REST) {
            self.resting = None;
            self.borrow(Some(now + LOOK), true, hand);
        }
    }

    /// Back to where the person here had it, or would have it by now: what they
    /// moved it meanwhile counts.
    pub fn give_back(&mut self, hand: &mut dyn Hand) {
        let Some(b) = self.borrowed.take() else { return };
        let home = b.home_now(hand);
        hand.put_back(home);
        self.theirs = None;
    }

    fn borrow(&mut self, until: Option<Instant>, looking: bool, hand: &mut dyn Hand) {
        let Some(spot) = self.spot else { return };
        // Unknown on a screen this program may not read: nowhere to go back to.
        let home = match &self.borrowed {
            Some(b) => Some(b.home_now(hand)),
            None => hand.at(),
        };
        hand.go(spot);
        self.borrowed = home.map(|home| Borrowed { home, left: hand.at().unwrap_or(spot), until, looking });
    }
}

impl Borrowed {
    fn home_now(&self, hand: &dyn Hand) -> Point {
        let (dx, dy) = hand.at().map_or((0, 0), |at| apart(at, self.left));
        (self.home.0 + dx, self.home.1 + dy)
    }
}

/// How far from `b` to `a`; nothing for what nobody did.
fn apart(a: Point, b: Point) -> Point {
    let d = (a.0 - b.0, a.1 - b.1);
    if d.0.abs() <= STILL && d.1.abs() <= STILL { (0, 0) } else { d }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake(Option<Point>);
    impl Hand for Fake {
        fn at(&self) -> Option<Point> {
            self.0
        }
        fn go(&mut self, to: Point) {
            self.0 = Some(to);
        }
        fn put_back(&mut self, to: Point) {
            self.0 = Some(to);
        }
    }

    const HOME: Point = (10, 10);
    const THERE: Point = (500, 400);

    /// The viewer points at `THERE`; the person here has theirs at `HOME`.
    fn pointing() -> (OwnPointer, Fake, Instant) {
        let (mut own, mut hand, now) = (OwnPointer::default(), Fake(Some(HOME)), Instant::now());
        own.set(true, &mut hand);
        own.moved(THERE, now, &mut hand);
        (own, hand, now)
    }

    /// Ticks from `from` on, for `ms`.
    fn pass(own: &mut OwnPointer, hand: &mut Fake, from: Instant, ms: u64) -> Instant {
        for at in (0..=ms).step_by(50) {
            own.tick(from + Duration::from_millis(at), hand);
        }
        from + Duration::from_millis(ms)
    }

    #[test]
    fn moving_leaves_theirs_alone() {
        let (own, hand, _) = pointing();
        assert_eq!((hand.0, own.spot()), (Some(HOME), Some(THERE)));
    }

    #[test]
    fn a_click_borrows_it_and_puts_it_back() {
        let (mut own, mut hand, now) = pointing();
        own.take(&mut hand);
        assert_eq!(hand.0, Some(THERE));
        own.done(now);
        let now = pass(&mut own, &mut hand, now, 250);
        assert_eq!(hand.0, Some(THERE), "a second click may follow");
        pass(&mut own, &mut hand, now, 100);
        assert_eq!(hand.0, Some(HOME));
        assert!(!own.waits(), "a click is no rest");
    }

    #[test]
    fn a_second_click_still_goes_home() {
        let (mut own, mut hand, now) = pointing();
        for _ in 0..2 {
            own.take(&mut hand);
            own.done(now);
        }
        pass(&mut own, &mut hand, now, 400);
        assert_eq!(hand.0, Some(HOME));
    }

    #[test]
    fn a_drag_follows_the_viewer_to_its_end() {
        let (mut own, mut hand, now) = pointing();
        own.take(&mut hand);
        own.moved((600, 450), now, &mut hand);
        assert_eq!(hand.0, Some((600, 450)));
        own.left(&mut hand);
        pass(&mut own, &mut hand, now, 10_000);
        assert_eq!(hand.0, Some((600, 450)), "the button is still down");
        own.done(now);
        pass(&mut own, &mut hand, now, 400);
        assert_eq!(hand.0, Some(HOME));
    }

    #[test]
    fn what_they_moved_it_meanwhile_counts() {
        let (mut own, mut hand, now) = pointing();
        own.take(&mut hand);
        own.done(now);
        hand.0 = Some((THERE.0 + 30, THERE.1 - 5));
        pass(&mut own, &mut hand, now, 400);
        assert_eq!(hand.0, Some((HOME.0 + 30, HOME.1 - 5)));
    }

    #[test]
    fn it_comes_to_a_resting_viewer_once_and_goes_back() {
        let (mut own, mut hand, now) = pointing();
        let now = pass(&mut own, &mut hand, now, 1_900);
        assert_eq!(hand.0, Some(HOME));
        let now = pass(&mut own, &mut hand, now, 200);
        assert_eq!(hand.0, Some(THERE));
        let now = pass(&mut own, &mut hand, now, 3_100);
        assert_eq!(hand.0, Some(HOME));
        assert!(!own.waits());
        pass(&mut own, &mut hand, now, 10_000);
        assert_eq!(hand.0, Some(HOME), "not again until it moves");
    }

    #[test]
    fn a_look_ends_when_either_of_them_moves() {
        let (mut own, mut hand, now) = pointing();
        let now = pass(&mut own, &mut hand, now, 2_100);
        assert_eq!(hand.0, Some(THERE));
        own.moved((510, 400), now, &mut hand);
        assert_eq!(hand.0, Some(HOME));

        let now = pass(&mut own, &mut hand, now, 2_100);
        assert_eq!(hand.0, Some((510, 400)));
        hand.0 = Some((520, 400));
        own.tick(now, &mut hand);
        assert_eq!(hand.0, Some((HOME.0 + 10, HOME.1)));
    }

    #[test]
    fn no_look_while_they_use_theirs() {
        let (mut own, mut hand, mut now) = pointing();
        for i in 0..8 {
            hand.0 = Some((20 + 10 * i, 10));
            now = pass(&mut own, &mut hand, now, 500);
        }
        assert_eq!(hand.0, Some((90, 10)));
        pass(&mut own, &mut hand, now, 1_100);
        assert_eq!(hand.0, Some(THERE), "once they stopped");
    }

    #[test]
    fn a_viewer_that_left_the_picture_is_not_resting() {
        let (mut own, mut hand, now) = pointing();
        own.left(&mut hand);
        pass(&mut own, &mut hand, now, 5_000);
        assert_eq!((hand.0, own.spot()), (Some(HOME), None));
    }

    #[test]
    fn turning_it_off_puts_it_back() {
        let (mut own, mut hand, _) = pointing();
        own.take(&mut hand);
        own.set(false, &mut hand);
        assert_eq!((hand.0, own.spot(), own.is_on()), (Some(HOME), None, false));
    }

    #[test]
    fn a_place_that_cannot_be_read_is_not_invented() {
        struct Blind(Vec<Point>);
        impl Hand for Blind {
            fn at(&self) -> Option<Point> {
                None
            }
            fn go(&mut self, to: Point) {
                self.0.push(to);
            }
            fn put_back(&mut self, _: Point) {
                panic!("there is nowhere to put it back");
            }
        }
        let (mut own, mut hand, now) = (OwnPointer::default(), Blind(vec![]), Instant::now());
        own.set(true, &mut hand);
        own.moved(THERE, now, &mut hand);
        own.take(&mut hand);
        own.done(now);
        own.tick(now + GRACE, &mut hand);
        assert_eq!(hand.0, [THERE]);
    }
}
