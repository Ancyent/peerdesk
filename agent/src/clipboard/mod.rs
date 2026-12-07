//! Two-way text clipboard sync between the host and the viewer of a session.
//!
//! The viewer opens a `clipboard` data channel. If the host permits it
//! (`allow_clipboard`, see `webrtc_peer::label_allowed`), the first such
//! channel of a session gets a worker thread that:
//! - polls the host clipboard and sends changed text to the viewer
//!   (debounced, capped at [`protocol::MAX_TEXT_BYTES`], never echoing back
//!   what the viewer just sent — see [`sync::SyncState`]);
//! - writes text received from the viewer to the host clipboard as soon as it
//!   arrives, so a paste keystroke that follows it finds it there.
//!
//! The worker lives exactly as long as the channel: it starts when the channel
//! opens and stops when the channel closes, the peer connection fails or
//! closes, or the session is replaced. Text only — images and files on the
//! clipboard are ignored (`get_text` yields nothing for them).
//!
//! Where the clipboard is read and written: in the agent's own process, which
//! must therefore sit on the user's interactive window station. The CLI agent
//! and the desktop app run as the user. The Windows service never touches the
//! clipboard itself: its session helper is launched into the console session on
//! `winsta0\default` (`winservice::launch`), and the window station — not the
//! desktop — owns the clipboard, so the helper reads and writes the signed-in
//! user's clipboard even while the secure desktop has the input. On Linux the
//! backend is X11 (`arboard` without its Wayland feature); on a Wayland session
//! it goes through XWayland — see docs/manual-test-guide.md, section 6.3.

pub mod protocol;
pub mod sync;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use protocol::{encode_text, encode_too_large, Reassembler, Received};
use sync::{LocalAction, SyncState};

/// How often the host clipboard is polled. A change is sent after it has been
/// seen on two consecutive polls, so it reaches the viewer within ~0.35–0.7 s.
pub const POLL_INTERVAL: Duration = Duration::from_millis(350);

/// A clipboard the worker can read and write. The real one is `arboard`;
/// tests substitute a fake.
pub trait Backend: Send {
    /// The clipboard's text, or `None` when it holds none (empty, non-text, or
    /// unreadable right now).
    fn get_text(&mut self) -> Option<String>;
    fn set_text(&mut self, text: &str) -> Result<(), String>;
    /// A counter that changes whenever the clipboard does, where the platform
    /// has one (Windows). Lets a poll skip opening the clipboard — which locks
    /// it against every other app for the duration — when nothing changed.
    fn change_count(&mut self) -> Option<u64> {
        None
    }
}

/// Opens a [`Backend`]. Called on the worker thread, once per session that
/// opens a permitted clipboard channel.
pub type BackendFactory = Arc<dyn Fn() -> Result<Box<dyn Backend>, String> + Send + Sync>;

/// What the worker hands the channel to send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outgoing {
    Text(String),
    TooLarge(usize),
}

/// The host's real clipboard.
pub fn system_backend() -> BackendFactory {
    #[cfg(feature = "gui-capture")]
    {
        Arc::new(|| {
            arboard::Clipboard::new()
                .map(|cb| Box::new(SystemClipboard { cb }) as Box<dyn Backend>)
                .map_err(|e| e.to_string())
        })
    }
    #[cfg(not(feature = "gui-capture"))]
    {
        Arc::new(|| Err("this build has no clipboard support".to_string()))
    }
}

#[cfg(feature = "gui-capture")]
struct SystemClipboard {
    cb: arboard::Clipboard,
}

#[cfg(feature = "gui-capture")]
impl Backend for SystemClipboard {
    fn get_text(&mut self) -> Option<String> {
        self.cb.get_text().ok()
    }

    fn set_text(&mut self, text: &str) -> Result<(), String> {
        self.cb.set_text(text).map_err(|e| e.to_string())
    }

    fn change_count(&mut self) -> Option<u64> {
        #[cfg(windows)]
        {
            // 0 means "no access to the window station's clipboard": no
            // counter to trust, so read every poll.
            let n = unsafe { windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber() };
            (n != 0).then_some(n as u64)
        }
        #[cfg(not(windows))]
        {
            None
        }
    }
}

/// Starts the worker thread. Returns the sender for text received from the
/// viewer. The thread ends when `stop` is set, when `out` is closed, or when
/// every clone of the returned sender is dropped.
pub fn spawn_worker(
    factory: BackendFactory,
    out: tokio::sync::mpsc::Sender<Outgoing>,
    stop: Arc<AtomicBool>,
    poll: Duration,
) -> std::sync::mpsc::SyncSender<String> {
    let (tx, rx) = std::sync::mpsc::sync_channel::<String>(8);
    let spawned = std::thread::Builder::new()
        .name("clipboard-sync".into())
        .spawn(move || run_worker(factory, rx, out, stop, poll));
    if let Err(e) = spawned {
        tracing::warn!("clipboard sync: could not start its thread: {}", e);
    }
    tx
}

fn run_worker(
    factory: BackendFactory,
    from_viewer: std::sync::mpsc::Receiver<String>,
    out: tokio::sync::mpsc::Sender<Outgoing>,
    stop: Arc<AtomicBool>,
    poll: Duration,
) {
    use std::sync::mpsc::RecvTimeoutError;

    let mut backend = match factory() {
        Ok(b) => b,
        Err(e) => {
            tracing::warn!("clipboard sync unavailable on this host: {}", e);
            return;
        }
    };
    tracing::info!("clipboard sync started");
    let mut seen_count = backend.change_count();
    let mut state = SyncState::new(backend.get_text());

    while !stop.load(Ordering::Acquire) {
        match from_viewer.recv_timeout(poll) {
            Ok(text) => {
                if !state.should_write_remote(&text) {
                    continue;
                }
                match backend.set_text(&text) {
                    Ok(()) => state.remote_written(text),
                    // Expected while the lock/sign-in/UAC screen has the input.
                    Err(e) if crate::desktop_switch::on_secure_desktop() => {
                        tracing::debug!("clipboard write failed (secure desktop): {}", e)
                    }
                    Err(e) => tracing::warn!("clipboard write failed: {}", e),
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                let count = backend.change_count();
                if count.is_some() && count == seen_count && !state.has_candidate() {
                    continue;
                }
                seen_count = count;
                let msg = match state.observe_local(backend.get_text()) {
                    LocalAction::Nothing => continue,
                    LocalAction::Send(text) => Outgoing::Text(text),
                    LocalAction::TooLarge(n) => {
                        tracing::info!("host clipboard is {} bytes, over the sync limit — not sent", n);
                        Outgoing::TooLarge(n)
                    }
                };
                if out.blocking_send(msg).is_err() {
                    break;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    tracing::info!("clipboard sync stopped");
}

/// Wires a permitted `clipboard` data channel to a new worker: messages from
/// the viewer are reassembled and written to the host clipboard, host changes
/// are chunked and sent to the viewer. Everything stops when `stop` is set
/// (session over) or the channel closes.
pub fn serve_channel(
    dc: Arc<webrtc::data_channel::RTCDataChannel>,
    factory: BackendFactory,
    stop: Arc<AtomicBool>,
) {
    let (out_tx, mut out_rx) = tokio::sync::mpsc::channel::<Outgoing>(8);
    let to_host = spawn_worker(factory, out_tx, Arc::clone(&stop), POLL_INTERVAL);

    // Host → viewer. Weak: the channel owns its handlers, and a strong
    // reference here would keep it alive after the session ends.
    let dc_weak = Arc::downgrade(&dc);
    let stop_send = Arc::clone(&stop);
    tokio::spawn(async move {
        let mut id: u32 = 0;
        'outer: while let Some(out) = out_rx.recv().await {
            let Some(dc) = dc_weak.upgrade() else { break };
            let msgs = match out {
                Outgoing::Text(text) => {
                    id = id.wrapping_add(1);
                    encode_text(id, &text)
                }
                Outgoing::TooLarge(n) => vec![encode_too_large(n)],
            };
            for m in msgs {
                if dc.send_text(m).await.is_err() {
                    break 'outer;
                }
            }
        }
        // The worker may be blocked in nothing but its poll: tell it to go.
        stop_send.store(true, Ordering::Release);
    });

    let stop_close = Arc::clone(&stop);
    dc.on_close(Box::new(move || {
        stop_close.store(true, Ordering::Release);
        Box::pin(async {})
    }));

    // Viewer → host.
    let reassembler = std::sync::Mutex::new(Reassembler::default());
    let to_host = std::sync::Mutex::new(to_host);
    dc.on_message(Box::new(move |msg| {
        if msg.is_string {
            let text = String::from_utf8_lossy(&msg.data);
            let received = match reassembler.lock() {
                Ok(mut r) => r.push(&text),
                Err(_) => Received::Pending,
            };
            match received {
                Received::Text(t) => {
                    if let Ok(tx) = to_host.lock() {
                        if tx.try_send(t).is_err() {
                            tracing::debug!("clipboard text from the viewer dropped: writer busy or gone");
                        }
                    }
                }
                Received::TooLarge(n) => {
                    tracing::info!("viewer clipboard is {} bytes, over the sync limit — ignored", n)
                }
                Received::Pending => {}
            }
        }
        Box::pin(async {})
    }));
}

#[cfg(test)]
pub(crate) mod testing {
    //! A shared in-memory clipboard for tests of the worker and the channel.
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct FakeState {
        pub text: Option<String>,
        pub writes: Vec<String>,
        pub opened: usize,
        pub closed: usize,
        pub fail_writes: bool,
        /// How many times a worker has read the clipboard.
        pub reads: usize,
    }

    #[derive(Clone, Default)]
    pub struct FakeClipboard(pub Arc<Mutex<FakeState>>);

    impl FakeClipboard {
        pub fn with_text(t: &str) -> Self {
            let f = Self::default();
            f.0.lock().unwrap().text = Some(t.to_string());
            f
        }
        pub fn set(&self, t: &str) {
            self.0.lock().unwrap().text = Some(t.to_string());
        }
        /// Waits until a worker has read the clipboard `n` times, so a test
        /// can change it knowing the worker already holds its starting text.
        pub async fn wait_for_reads(&self, n: usize) {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            while self.0.lock().unwrap().reads < n {
                assert!(std::time::Instant::now() < deadline, "the worker never read the clipboard");
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        }
        pub fn writes(&self) -> Vec<String> {
            self.0.lock().unwrap().writes.clone()
        }
        pub fn opened(&self) -> usize {
            self.0.lock().unwrap().opened
        }
        /// How many opened backends have since been dropped — a worker that
        /// exited drops its backend.
        pub fn closed(&self) -> usize {
            self.0.lock().unwrap().closed
        }
        pub fn factory(&self) -> BackendFactory {
            let shared = self.clone();
            Arc::new(move || {
                shared.0.lock().unwrap().opened += 1;
                Ok(Box::new(Handle(shared.clone())) as Box<dyn Backend>)
            })
        }
    }

    /// What a worker holds; counts itself closed when dropped.
    struct Handle(FakeClipboard);

    impl Drop for Handle {
        fn drop(&mut self) {
            if let Ok(mut s) = (self.0).0.lock() {
                s.closed += 1;
            }
        }
    }

    impl Backend for Handle {
        fn get_text(&mut self) -> Option<String> {
            self.0.get_text()
        }
        fn set_text(&mut self, text: &str) -> Result<(), String> {
            self.0.set_text(text)
        }
    }

    impl Backend for FakeClipboard {
        fn get_text(&mut self) -> Option<String> {
            let mut s = self.0.lock().unwrap();
            s.reads += 1;
            s.text.clone()
        }
        fn set_text(&mut self, text: &str) -> Result<(), String> {
            let mut s = self.0.lock().unwrap();
            if s.fail_writes {
                return Err("fake write failure".into());
            }
            s.text = Some(text.to_string());
            s.writes.push(text.to_string());
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::FakeClipboard;
    use super::*;

    const FAST: Duration = Duration::from_millis(10);

    async fn next(rx: &mut tokio::sync::mpsc::Receiver<Outgoing>) -> Option<Outgoing> {
        tokio::time::timeout(Duration::from_millis(500), rx.recv()).await.ok().flatten()
    }

    #[tokio::test]
    async fn a_host_change_reaches_the_viewer_but_the_starting_text_does_not() {
        let fake = FakeClipboard::with_text("before the session");
        let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(8);
        let stop = Arc::new(AtomicBool::new(false));
        let _tx = spawn_worker(fake.factory(), out_tx, Arc::clone(&stop), FAST);

        assert_eq!(next(&mut out_rx).await, None, "pre-session clipboard leaked to the viewer");
        fake.set("copied on the host");
        assert_eq!(next(&mut out_rx).await, Some(Outgoing::Text("copied on the host".into())));
        stop.store(true, Ordering::Release);
    }

    #[tokio::test]
    async fn viewer_text_is_written_and_not_echoed() {
        let fake = FakeClipboard::with_text("old");
        let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(8);
        let stop = Arc::new(AtomicBool::new(false));
        let tx = spawn_worker(fake.factory(), out_tx, Arc::clone(&stop), FAST);

        tx.send("from the viewer".into()).unwrap();
        assert_eq!(next(&mut out_rx).await, None, "the viewer's own text came back to it");
        assert_eq!(fake.writes(), vec!["from the viewer".to_string()]);
        stop.store(true, Ordering::Release);
    }

    #[tokio::test]
    async fn an_oversized_host_clipboard_is_announced_not_sent() {
        let fake = FakeClipboard::with_text("old");
        let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(8);
        let stop = Arc::new(AtomicBool::new(false));
        let _tx = spawn_worker(fake.factory(), out_tx, Arc::clone(&stop), FAST);

        // The first read is the starting text, which is never sent: change
        // the clipboard only after it, or the big text becomes the start.
        fake.wait_for_reads(2).await;
        let big = "x".repeat(protocol::MAX_TEXT_BYTES + 10);
        fake.set(&big);
        assert_eq!(next(&mut out_rx).await, Some(Outgoing::TooLarge(big.len())));
        stop.store(true, Ordering::Release);
    }

    #[tokio::test]
    async fn the_worker_stops_when_told() {
        let fake = FakeClipboard::with_text("old");
        let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(8);
        let stop = Arc::new(AtomicBool::new(false));
        let _tx = spawn_worker(fake.factory(), out_tx, Arc::clone(&stop), FAST);
        stop.store(true, Ordering::Release);
        // The worker drops its sender on the way out, which closes the channel.
        let closed = tokio::time::timeout(Duration::from_secs(2), out_rx.recv()).await;
        assert_eq!(closed, Ok(None), "the worker kept running after stop");
    }

    #[tokio::test]
    async fn an_unavailable_clipboard_ends_the_worker_quietly() {
        let factory: BackendFactory = Arc::new(|| Err("no display".into()));
        let (out_tx, mut out_rx) = tokio::sync::mpsc::channel(8);
        let _tx = spawn_worker(factory, out_tx, Arc::new(AtomicBool::new(false)), FAST);
        let closed = tokio::time::timeout(Duration::from_secs(2), out_rx.recv()).await;
        assert_eq!(closed, Ok(None));
    }
}
