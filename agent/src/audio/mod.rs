//! Host audio for a session: what this computer's speakers play, captured,
//! encoded as Opus and sent to the viewer on the session's WebRTC audio track.
//!
//! Gated by `allow_audio` (per permission profile) and only ever served in a
//! GUI session; see `session_permissions` in `lib.rs` and `PeerConnection`.
//!
//! # Lifetime
//!
//! One worker thread per session, started when the viewer's offer asks for
//! audio and stopped when the session ends: closed, dropped, failed, or
//! replaced by the next viewer (the same moments that stop the clipboard
//! worker). Nothing is captured between sessions.
//!
//! # Capture, per OS
//!
//! - **Linux** — the default sink's monitor, through `parec` (PulseAudio, and
//!   PipeWire via `pipewire-pulse`) or else `pw-record`. See `linux.rs`.
//! - **Windows** — WASAPI loopback on the default playback device, through
//!   cpal. See `windows.rs`.
//! - Anything else (macOS) — no system-audio capture; never announced.
//!
//! # Format
//!
//! 48 kHz stereo, 20 ms Opus frames ([`FRAME_SAMPLES`] per channel), which is
//! what every browser's WebRTC stack expects for `opus/48000/2`.
//!
//! # Failure
//!
//! Audio is never worth a session. A host with no sound server, no playback
//! device, or a headless build logs why and carries on without audio; a
//! capture that breaks mid-session (device unplugged, default device changed,
//! sound server restarted) is reopened a few times, then given up quietly.

#[cfg(all(feature = "gui-capture", target_os = "linux"))]
mod linux;
#[cfg(feature = "gui-capture")]
pub mod opus;
pub mod pcm;
#[cfg(all(feature = "gui-capture", windows))]
mod windows;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const SAMPLE_RATE: u32 = 48_000;
pub const CHANNELS: usize = 2;
/// One Opus frame: 20 ms.
pub const FRAME_DURATION: Duration = Duration::from_millis(20);
/// Samples per channel in one frame.
pub const FRAME_SAMPLES: usize = 960;
/// Interleaved samples in one frame.
pub const FRAME_LEN: usize = FRAME_SAMPLES * CHANNELS;

/// Whether this build can capture the host's audio at all. Hosts that cannot
/// never announce audio, so no viewer draws a control that would do nothing.
pub const SUPPORTED: bool = cfg!(all(
    feature = "gui-capture",
    any(target_os = "linux", windows)
));

/// After this long without audio from the device, the worker starts sending
/// silence. WASAPI loopback delivers nothing while nothing plays, and a track
/// that stops for seconds and then resumes plays back late or choppy.
pub const IDLE_AFTER: Duration = Duration::from_millis(200);

/// How long one `Source::read` waits for audio.
const READ_TIMEOUT: Duration = Duration::from_millis(20);

/// How many times a broken capture is reopened in one session.
const MAX_REOPENS: u32 = 3;
const REOPEN_DELAY: Duration = Duration::from_secs(1);

/// Where the host's audio comes from: interleaved stereo `i16` at
/// [`SAMPLE_RATE`], in chunks of any size. Opened and used on the worker
/// thread only, so it need not be `Send`.
pub trait Source {
    /// The next chunk, `Ok(None)` if none arrived within `timeout`, or `Err`
    /// if the capture is broken.
    fn read(&mut self, timeout: Duration) -> Result<Option<Vec<i16>>, String>;
}

/// Encodes one frame of [`FRAME_LEN`] interleaved samples into a packet.
pub trait Encoder {
    fn encode(&mut self, frame: &[i16]) -> Result<Vec<u8>, String>;
}

pub type SourceFactory = Arc<dyn Fn() -> Result<Box<dyn Source>, String> + Send + Sync>;
pub type EncoderFactory = Arc<dyn Fn() -> Result<Box<dyn Encoder>, String> + Send + Sync>;

/// What a session's audio worker opens. The real one is [`system_capture`];
/// tests substitute fakes.
#[derive(Clone)]
pub struct Capture {
    pub source: SourceFactory,
    pub encoder: EncoderFactory,
}

/// The host's real audio and the Opus encoder.
pub fn system_capture() -> Capture {
    Capture {
        source: Arc::new(open_system_source),
        encoder: Arc::new(open_encoder),
    }
}

fn open_system_source() -> Result<Box<dyn Source>, String> {
    #[cfg(all(feature = "gui-capture", target_os = "linux"))]
    {
        linux::open()
    }
    #[cfg(all(feature = "gui-capture", windows))]
    {
        windows::open()
    }
    #[cfg(not(all(feature = "gui-capture", any(target_os = "linux", windows))))]
    {
        Err("this build cannot capture the host's audio".into())
    }
}

fn open_encoder() -> Result<Box<dyn Encoder>, String> {
    #[cfg(feature = "gui-capture")]
    {
        opus::OpusEncoder::new().map(|e| Box::new(e) as Box<dyn Encoder>)
    }
    #[cfg(not(feature = "gui-capture"))]
    {
        Err("this build has no audio encoder".into())
    }
}

/// Paces silence while the device delivers nothing (see [`IDLE_AFTER`]):
/// one frame per [`FRAME_DURATION`] of wall time, starting once the device
/// has been quiet that long, and stopping the moment audio returns.
pub struct IdlePad {
    last_audio: Instant,
    idle_since: Option<Instant>,
    sent: u64,
}

impl IdlePad {
    /// Most frames handed out at once, so a worker that was descheduled for
    /// a while does not dump seconds of silence in one burst.
    const MAX_BURST: u64 = 5;

    pub fn new(now: Instant) -> Self {
        Self { last_audio: now, idle_since: None, sent: 0 }
    }

    /// Audio arrived.
    pub fn audio(&mut self, now: Instant) {
        self.last_audio = now;
        self.idle_since = None;
        self.sent = 0;
    }

    /// How many silent frames are due now.
    pub fn due(&mut self, now: Instant) -> u64 {
        if now.saturating_duration_since(self.last_audio) < IDLE_AFTER {
            return 0;
        }
        let since = *self.idle_since.get_or_insert(now);
        let frame_ms = FRAME_DURATION.as_millis() as u64;
        let total = now.saturating_duration_since(since).as_millis() as u64 / frame_ms + 1;
        let due = total.saturating_sub(self.sent).min(Self::MAX_BURST);
        // Frames skipped by the burst cap are skipped for good: catching up
        // later would only add latency.
        self.sent = total;
        due
    }
}

/// Starts the worker thread for one session. Encoded packets go to `out`;
/// the thread ends when `stop` is set, when `out` is closed, or when capture
/// cannot be (re)opened. Returns whether the thread started.
pub fn spawn_worker(
    capture: Capture,
    out: tokio::sync::mpsc::Sender<Vec<u8>>,
    stop: Arc<AtomicBool>,
) -> bool {
    let spawned = std::thread::Builder::new()
        .name("audio-capture".into())
        .spawn(move || run_worker(capture, out, stop));
    match spawned {
        Ok(_) => true,
        Err(e) => {
            tracing::warn!("audio: could not start the capture thread: {}", e);
            false
        }
    }
}

/// What happened to one encoded frame.
enum Sent {
    Ok,
    /// The session is gone (the packet sender closed): stop.
    Closed,
}

fn emit(encoder: &mut dyn Encoder, frame: &[i16], out: &tokio::sync::mpsc::Sender<Vec<u8>>) -> Sent {
    use tokio::sync::mpsc::error::TrySendError;
    let packet = match encoder.encode(frame) {
        Ok(p) => p,
        Err(e) => {
            tracing::debug!("audio: frame not encoded: {}", e);
            return Sent::Ok;
        }
    };
    match out.try_send(packet) {
        // Full: the network side is behind. Late audio is worse than a gap.
        Ok(()) | Err(TrySendError::Full(_)) => Sent::Ok,
        Err(TrySendError::Closed(_)) => Sent::Closed,
    }
}

fn run_worker(capture: Capture, out: tokio::sync::mpsc::Sender<Vec<u8>>, stop: Arc<AtomicBool>) {
    let mut encoder = match (capture.encoder)() {
        Ok(e) => e,
        Err(e) => {
            tracing::warn!("audio: no encoder ({}); the session continues without audio", e);
            return;
        }
    };
    let mut source = match (capture.source)() {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(
                "audio: host audio unavailable ({}); the session continues without audio",
                e
            );
            return;
        }
    };
    tracing::info!("audio capture started");
    let silence = vec![0i16; FRAME_LEN];
    let mut frames = pcm::FrameBuffer::default();
    let mut idle = IdlePad::new(Instant::now());
    let mut reopens_left = MAX_REOPENS;

    'session: while !stop.load(Ordering::Acquire) {
        match source.read(READ_TIMEOUT) {
            Ok(Some(samples)) => {
                idle.audio(Instant::now());
                frames.push(&samples);
                while let Some(frame) = frames.pop() {
                    if let Sent::Closed = emit(encoder.as_mut(), &frame, &out) {
                        break 'session;
                    }
                }
            }
            Ok(None) => {
                let due = idle.due(Instant::now());
                if due > 0 {
                    frames.clear();
                }
                for _ in 0..due {
                    if let Sent::Closed = emit(encoder.as_mut(), &silence, &out) {
                        break 'session;
                    }
                }
            }
            Err(e) => {
                if reopens_left == 0 {
                    tracing::warn!("audio: capture failed ({}); giving up for this session", e);
                    break;
                }
                reopens_left -= 1;
                tracing::warn!("audio: capture failed ({}); reopening", e);
                // Release the broken device before opening it again.
                drop(std::mem::replace(&mut source, Box::new(Closed)));
                if !sleep_unless_stopped(REOPEN_DELAY, &stop) {
                    break;
                }
                match (capture.source)() {
                    Ok(s) => source = s,
                    Err(e) => {
                        tracing::warn!("audio: cannot reopen capture ({}); giving up for this session", e);
                        break;
                    }
                }
            }
        }
    }
    tracing::info!("audio capture stopped");
}

/// A source that is gone; stands in while a broken one is replaced.
struct Closed;

impl Source for Closed {
    fn read(&mut self, _: Duration) -> Result<Option<Vec<i16>>, String> {
        Err("closed".into())
    }
}

/// Sleeps `total`, waking early if `stop` is set. False if it was.
fn sleep_unless_stopped(total: Duration, stop: &AtomicBool) -> bool {
    let step = Duration::from_millis(50);
    let mut left = total;
    while !left.is_zero() {
        if stop.load(Ordering::Acquire) {
            return false;
        }
        let s = left.min(step);
        std::thread::sleep(s);
        left -= s;
    }
    !stop.load(Ordering::Acquire)
}

/// Whether an SDP offer asks this side to send audio: an `m=audio` section
/// that is not rejected (port 0) and does not say it only sends. Viewers
/// older than audio support offer no audio section at all.
pub fn offer_wants_audio(sdp: &str) -> bool {
    let mut in_audio = false;
    let mut wants = false;
    for line in sdp.lines().map(str::trim) {
        if let Some(media) = line.strip_prefix("m=") {
            if in_audio && wants {
                return true;
            }
            let mut parts = media.split_whitespace();
            in_audio = parts.next() == Some("audio") && parts.next() != Some("0");
            wants = in_audio;
        } else if in_audio && (line == "a=sendonly" || line == "a=inactive") {
            wants = false;
        }
    }
    in_audio && wants
}

#[cfg(test)]
pub(crate) mod testing {
    //! Fake capture for tests of the worker and the peer connection.
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct FakeState {
        /// Sources opened / dropped so far.
        pub opened: usize,
        pub closed: usize,
        /// Chunks handed out by every source, in order; once empty, reads
        /// time out (a quiet device).
        pub chunks: std::collections::VecDeque<Vec<i16>>,
        /// Fail every open.
        pub unavailable: bool,
        /// The next read of the current source fails (once).
        pub break_next_read: bool,
        pub encoded: usize,
    }

    #[derive(Clone, Default)]
    pub struct FakeAudio(pub Arc<Mutex<FakeState>>);

    impl FakeAudio {
        pub fn unavailable() -> Self {
            let f = Self::default();
            f.0.lock().unwrap().unavailable = true;
            f
        }
        pub fn push(&self, samples: Vec<i16>) {
            self.0.lock().unwrap().chunks.push_back(samples);
        }
        pub fn opened(&self) -> usize {
            self.0.lock().unwrap().opened
        }
        pub fn closed(&self) -> usize {
            self.0.lock().unwrap().closed
        }
        pub fn capture(&self) -> Capture {
            let src = self.clone();
            let enc = self.clone();
            Capture {
                source: Arc::new(move || {
                    let mut s = src.0.lock().unwrap();
                    if s.unavailable {
                        return Err("no sound server".into());
                    }
                    s.opened += 1;
                    Ok(Box::new(FakeSource(src.clone())) as Box<dyn Source>)
                }),
                encoder: Arc::new(move || Ok(Box::new(FakeEncoder(enc.clone())) as Box<dyn Encoder>)),
            }
        }
        /// Waits (up to 5 s) until `f` holds.
        pub async fn wait_until(&self, what: &str, f: impl Fn(&FakeState) -> bool) {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !f(&self.0.lock().unwrap()) {
                assert!(Instant::now() < deadline, "timed out waiting until {what}");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
    }

    struct FakeSource(FakeAudio);

    impl Drop for FakeSource {
        fn drop(&mut self) {
            if let Ok(mut s) = (self.0).0.lock() {
                s.closed += 1;
            }
        }
    }

    impl Source for FakeSource {
        fn read(&mut self, timeout: Duration) -> Result<Option<Vec<i16>>, String> {
            let next = {
                let mut s = self.0 .0.lock().unwrap();
                if std::mem::take(&mut s.break_next_read) {
                    return Err("device unplugged".into());
                }
                s.chunks.pop_front()
            };
            match next {
                Some(c) => Ok(Some(c)),
                None => {
                    std::thread::sleep(timeout);
                    Ok(None)
                }
            }
        }
    }

    /// "Encodes" a frame as its first sample's two bytes, so a test can tell
    /// real frames from silence.
    struct FakeEncoder(FakeAudio);

    impl Encoder for FakeEncoder {
        fn encode(&mut self, frame: &[i16]) -> Result<Vec<u8>, String> {
            assert_eq!(frame.len(), FRAME_LEN, "the worker must only encode whole frames");
            self.0 .0.lock().unwrap().encoded += 1;
            Ok(frame[0].to_le_bytes().to_vec())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::FakeAudio;
    use super::*;

    async fn next(rx: &mut tokio::sync::mpsc::Receiver<Vec<u8>>) -> Option<Vec<u8>> {
        tokio::time::timeout(Duration::from_secs(2), rx.recv()).await.ok().flatten()
    }

    #[test]
    fn only_linux_and_windows_gui_builds_capture_audio() {
        assert_eq!(
            SUPPORTED,
            cfg!(feature = "gui-capture") && cfg!(any(target_os = "linux", windows))
        );
    }

    #[tokio::test]
    async fn captured_audio_is_framed_and_encoded() {
        let fake = FakeAudio::default();
        // A frame and a half, then the other half: two whole frames.
        fake.push(vec![7; FRAME_LEN + FRAME_LEN / 2]);
        fake.push(vec![9; FRAME_LEN / 2]);
        let (tx, mut rx) = tokio::sync::mpsc::channel(16);
        let stop = Arc::new(AtomicBool::new(false));
        assert!(spawn_worker(fake.capture(), tx, Arc::clone(&stop)));
        assert_eq!(next(&mut rx).await, Some(7i16.to_le_bytes().to_vec()));
        assert_eq!(next(&mut rx).await, Some(7i16.to_le_bytes().to_vec()));
        stop.store(true, Ordering::Release);
    }

    #[tokio::test]
    async fn the_worker_stops_and_releases_the_device_when_told() {
        let fake = FakeAudio::default();
        let (tx, mut rx) = tokio::sync::mpsc::channel(64);
        let stop = Arc::new(AtomicBool::new(false));
        spawn_worker(fake.capture(), tx, Arc::clone(&stop));
        fake.wait_until("the source is open", |s| s.opened == 1).await;
        stop.store(true, Ordering::Release);
        fake.wait_until("the source is released", |s| s.closed == 1).await;
        // The worker dropped its sender on the way out.
        let drained = tokio::time::timeout(Duration::from_secs(2), async {
            while rx.recv().await.is_some() {}
        })
        .await;
        assert!(drained.is_ok(), "the worker kept running after stop");
        assert_eq!((fake.opened(), fake.closed()), (1, 1));
    }

    #[tokio::test]
    async fn the_worker_stops_when_the_session_side_goes_away() {
        // The packet sender ends with the session; the worker must notice on
        // its next frame instead of capturing for nobody.
        let fake = FakeAudio::default();
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        spawn_worker(fake.capture(), tx, Arc::new(AtomicBool::new(false)));
        fake.wait_until("the source is open", |s| s.opened == 1).await;
        drop(rx);
        fake.push(vec![1; FRAME_LEN]);
        fake.wait_until("the source is released", |s| s.closed == 1).await;
    }

    #[tokio::test]
    async fn a_host_without_audio_ends_the_worker_quietly() {
        let fake = FakeAudio::unavailable();
        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        spawn_worker(fake.capture(), tx, Arc::new(AtomicBool::new(false)));
        let closed = tokio::time::timeout(Duration::from_secs(2), rx.recv()).await;
        assert_eq!(closed, Ok(None), "no packets, and the channel closes");
        assert_eq!(fake.opened(), 0);
    }

    #[tokio::test]
    async fn a_quiet_device_is_filled_with_silence() {
        let fake = FakeAudio::default();
        let (tx, mut rx) = tokio::sync::mpsc::channel(64);
        let stop = Arc::new(AtomicBool::new(false));
        spawn_worker(fake.capture(), tx, Arc::clone(&stop));
        // Nothing pushed: after IDLE_AFTER the worker sends silent frames.
        let first = next(&mut rx).await.expect("no silence while the device was quiet");
        assert_eq!(first, 0i16.to_le_bytes().to_vec());
        // Audio returning takes over at once.
        fake.push(vec![5; FRAME_LEN]);
        let resumed = tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if rx.recv().await == Some(5i16.to_le_bytes().to_vec()) {
                    break;
                }
            }
        })
        .await;
        assert!(resumed.is_ok(), "real audio never replaced the silence");
        stop.store(true, Ordering::Release);
    }

    #[tokio::test]
    async fn a_broken_capture_is_reopened() {
        let fake = FakeAudio::default();
        let (tx, mut rx) = tokio::sync::mpsc::channel(64);
        let stop = Arc::new(AtomicBool::new(false));
        spawn_worker(fake.capture(), tx, Arc::clone(&stop));
        fake.wait_until("the source is open", |s| s.opened == 1).await;
        fake.0.lock().unwrap().break_next_read = true;
        fake.wait_until("the source is reopened", |s| s.opened == 2 && s.closed == 1).await;
        fake.push(vec![3; FRAME_LEN]);
        let got = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                if rx.recv().await == Some(3i16.to_le_bytes().to_vec()) {
                    break;
                }
            }
        })
        .await;
        assert!(got.is_ok(), "no audio after the reopen");
        stop.store(true, Ordering::Release);
        fake.wait_until("every source is released", |s| s.closed == 2).await;
    }

    #[test]
    fn silence_starts_after_the_idle_threshold_and_is_paced() {
        let t0 = Instant::now();
        let mut pad = IdlePad::new(t0);
        assert_eq!(pad.due(t0 + Duration::from_millis(100)), 0, "too early");
        let start = t0 + IDLE_AFTER;
        assert_eq!(pad.due(start), 1, "one frame as soon as the device is idle");
        assert_eq!(pad.due(start + Duration::from_millis(10)), 0);
        assert_eq!(pad.due(start + Duration::from_millis(20)), 1);
        assert_eq!(pad.due(start + Duration::from_millis(60)), 2);
        // A long stall is not caught up in one burst.
        assert_eq!(pad.due(start + Duration::from_secs(5)), IdlePad::MAX_BURST);
        assert_eq!(pad.due(start + Duration::from_secs(5)), 0);
        // Audio returning resets it.
        let back = start + Duration::from_secs(6);
        pad.audio(back);
        assert_eq!(pad.due(back + Duration::from_millis(100)), 0);
    }

    const VIEWER_OFFER: &str = "v=0\r\n\
        m=video 9 UDP/TLS/RTP/SAVPF 96\r\n\
        a=recvonly\r\n\
        m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n\
        a=recvonly\r\n\
        a=rtpmap:111 opus/48000/2\r\n\
        m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";

    #[test]
    fn an_offer_with_a_receiving_audio_section_wants_audio() {
        assert!(offer_wants_audio(VIEWER_OFFER));
        assert!(offer_wants_audio(&VIEWER_OFFER.replace("a=recvonly", "a=sendrecv")));
    }

    #[test]
    fn an_offer_without_audio_does_not() {
        // A viewer older than audio support: video and data channels only.
        let old = "v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=recvonly\r\n\
                   m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
        assert!(!offer_wants_audio(old));
    }

    #[test]
    fn a_rejected_or_send_only_audio_section_does_not() {
        assert!(!offer_wants_audio(&VIEWER_OFFER.replace("m=audio 9", "m=audio 0")));
        // The recvonly in the video section must not count for audio.
        let audio_sendonly = VIEWER_OFFER.replace(
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly",
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly",
        );
        assert!(!offer_wants_audio(&audio_sendonly));
        assert!(!offer_wants_audio(&VIEWER_OFFER.replace(
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly",
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=inactive",
        )));
    }
}
