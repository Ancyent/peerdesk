//! Which way a session's picture is encoded.
//!
//! The viewer's offer lists what it can play, and this machine picks: the best
//! picture it can make in time. A machine that falls behind steps down during
//! the session, and later sessions start from what it could keep up with.

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Best picture first. Each is faster than the one before it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Way {
    Av1,
    /// H.264 tuned for text and windows.
    H264Screen,
    /// H.264 as for a camera: quick, and skips frames when a lot changes.
    H264Fast,
}

impl Way {
    pub fn mime(self) -> &'static str {
        match self {
            Way::Av1 => "video/AV1",
            _ => "video/H264",
        }
    }

    fn faster(self) -> Option<Way> {
        match self {
            Way::Av1 => Some(Way::H264Screen),
            Way::H264Screen => Some(Way::H264Fast),
            Way::H264Fast => None,
        }
    }
}

/// Frames an average is taken over: about two seconds.
const WINDOW: u32 = 60;
/// Share of the time between frames that AV1 may take. What comes after it is
/// nearly as sharp at a third of the processor time, so a machine that cannot
/// keep the full rate with AV1 is better off there.
const AV1_BUDGET: f64 = 0.85;
/// H.264 for screens may take this long a frame: about 16 a second. The quick
/// one keeps its rate of bits by skipping frames, so it is not worth going to
/// before that: on a 2013 server it gave 10 frames a second of scrolling text
/// where this one gave 27.
const SLOWEST_FRAME: f64 = 0.060;
/// How long a machine that fell behind is taken to still be slow. It may only
/// have been busy with something else.
const REMEMBER: Duration = Duration::from_secs(30 * 60);
/// With fewer processors than this, AV1 would take the machine from the person
/// at it.
const AV1_MIN_CORES: usize = 4;

/// Whether the viewer can play AV1: its offer names it for the video. One that
/// does not say gets H.264, which every PeerDesk has always played.
pub fn offers_av1(sdp: &str) -> bool {
    let mut video = false;
    for line in sdp.lines() {
        if let Some(media) = line.strip_prefix("m=") {
            video = media.starts_with("video ");
        } else if video && line.starts_with("a=rtpmap:") {
            if let Some((_, codec)) = line.split_once(' ') {
                if codec.trim().to_ascii_uppercase().starts_with("AV1/") {
                    return true;
                }
            }
        }
    }
    false
}

/// What was too slow, for how many pixels a second, and when.
static TOO_SLOW: Mutex<Option<(Way, u64, Instant)>> = Mutex::new(None);

fn pixel_rate(width: u32, height: u32, fps: u32) -> u64 {
    u64::from(width) * u64::from(height) * u64::from(fps)
}

/// The way to start a session with.
pub fn first(viewer_plays_av1: bool) -> Way {
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    if cfg!(feature = "av1") && viewer_plays_av1 && cores >= AV1_MIN_CORES { Way::Av1 } else { Way::H264Screen }
}

/// `way`, or a faster one when this machine lately could not keep up with it
/// at this size.
pub fn kept_up(way: Way, width: u32, height: u32, fps: u32) -> Way {
    let Ok(slow) = TOO_SLOW.lock() else { return way };
    after(way, *slow, pixel_rate(width, height, fps), Instant::now())
}

fn after(way: Way, slow: Option<(Way, u64, Instant)>, rate: u64, now: Instant) -> Way {
    match slow {
        Some((was, at, when)) if way <= was && rate >= at && now.duration_since(when) < REMEMBER => was.faster().unwrap_or(was),
        _ => way,
    }
}

/// Watches how long frames take and says when to step down.
pub struct Pace {
    frames: u32,
    spent: Duration,
}

impl Pace {
    pub fn new() -> Self {
        Self { frames: 0, spent: Duration::ZERO }
    }

    /// Notes one encoded frame. Some: from now on use this way instead.
    pub fn frame(&mut self, way: Way, took: Duration, width: u32, height: u32, fps: u32) -> Option<Way> {
        self.frames += 1;
        self.spent += took;
        if self.frames < WINDOW {
            return None;
        }
        let average = self.spent.as_secs_f64() / f64::from(self.frames);
        *self = Self::new();
        let between = 1.0 / f64::from(fps.max(1));
        let allowed = if way == Way::Av1 { AV1_BUDGET * between } else { SLOWEST_FRAME.max(between) };
        if average <= allowed {
            return None;
        }
        let next = way.faster()?;
        tracing::info!("{way:?} takes {:.0} ms a frame at {width}x{height}: changing to {next:?}", average * 1000.0);
        if let Ok(mut slow) = TOO_SLOW.lock() {
            *slow = Some((way, pixel_rate(width, height, fps), Instant::now()));
        }
        Some(next)
    }
}

impl Default for Pace {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OFFER: &str = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\nm=video 9 UDP/TLS/RTP/SAVPF 96 45\r\na=rtpmap:96 VP8/90000\r\na=rtpmap:45 AV1/90000\r\na=fmtp:45 level-idx=5;profile=0;tier=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";

    #[test]
    fn av1_counts_only_when_the_video_offers_it() {
        assert!(offers_av1(OFFER));
        assert!(!offers_av1(&OFFER.replace("AV1/90000", "H264/90000")));
        // The trial name from before the standard, which plays differently.
        assert!(!offers_av1(&OFFER.replace("AV1/90000", "AV1X/90000")));
        assert!(!offers_av1("m=audio 9 x 45\r\na=rtpmap:45 AV1/90000\r\n"));
        assert!(!offers_av1(""));
    }

    #[test]
    fn a_viewer_without_av1_gets_h264() {
        assert_eq!(first(false), Way::H264Screen);
        assert_eq!(Way::H264Screen.mime(), "video/H264");
        assert_eq!(Way::H264Fast.mime(), "video/H264");
    }

    #[test]
    fn steps_down_only_after_staying_too_slow() {
        let mut pace = Pace::new();
        let ms = Duration::from_millis;
        for _ in 0..WINDOW * 3 {
            assert_eq!(pace.frame(Way::H264Screen, ms(50), 64, 64, 30), None);
        }
        // One slow frame, a whole picture say, is not being slow.
        assert_eq!(pace.frame(Way::H264Screen, ms(400), 64, 64, 30), None);
        for _ in 1..WINDOW {
            assert_eq!(pace.frame(Way::H264Screen, ms(50), 64, 64, 30), None);
        }
        // Slow, but as fast as was asked for.
        for _ in 0..WINDOW {
            assert_eq!(pace.frame(Way::H264Screen, ms(90), 64, 64, 10), None);
        }
        for _ in 1..WINDOW {
            assert_eq!(pace.frame(Way::H264Screen, ms(70), 64, 64, 30), None);
        }
        assert_eq!(pace.frame(Way::H264Screen, ms(70), 64, 64, 30), Some(Way::H264Fast));
        for _ in 1..WINDOW {
            assert_eq!(pace.frame(Way::Av1, ms(30), 64, 64, 30), None);
        }
        assert_eq!(pace.frame(Way::Av1, ms(30), 64, 64, 30), Some(Way::H264Screen), "AV1 has to keep the full rate");
        for _ in 0..WINDOW {
            assert_eq!(pace.frame(Way::H264Fast, ms(90), 64, 64, 30), None, "there is nothing faster");
        }
    }

    #[test]
    fn a_later_session_starts_from_what_kept_up() {
        let now = Instant::now();
        let slow = Some((Way::Av1, 1000, now));
        assert_eq!(after(Way::Av1, None, 1000, now), Way::Av1);
        assert_eq!(after(Way::Av1, slow, 1000, now), Way::H264Screen);
        assert_eq!(after(Way::Av1, slow, 999, now), Way::Av1, "a smaller picture may well keep up");
        assert_eq!(after(Way::H264Screen, slow, 1000, now), Way::H264Screen);
        assert_eq!(after(Way::Av1, slow, 1000, now + REMEMBER), Way::Av1, "it may only have been busy");
        assert_eq!(after(Way::Av1, Some((Way::H264Screen, 1000, now)), 1000, now), Way::H264Fast);
    }
}
