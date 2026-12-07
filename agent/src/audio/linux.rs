//! Linux: what the speakers play, read from the default sink's monitor.
//!
//! Through a helper process rather than a library: `parec` (PulseAudio's
//! recorder, which PipeWire also serves through `pipewire-pulse`) and, failing
//! that, PipeWire's own `pw-record`. Either writes raw 48 kHz stereo `s16le`
//! to a pipe. Linking libpulse or libpipewire instead would make the agent
//! binary fail to start on a host without them; a missing tool only means a
//! session without sound.
//!
//! The agent runs inside the user's graphical session in GUI mode (it needs
//! its DISPLAY), so the helper inherits the session's `XDG_RUNTIME_DIR` and
//! reaches the user's sound server.

use super::pcm::S16leDecoder;
use super::Source;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;

/// 20 ms of 48 kHz stereo s16: one read per Opus frame.
const CHUNK_BYTES: usize = 3840;

/// How long a freshly started recorder gets to prove it works (deliver data,
/// or at least not exit) before the next one is tried.
const STARTUP_GRACE: Duration = Duration::from_millis(400);

/// A recorder command line, in the order they are tried.
struct Recorder {
    program: &'static str,
    args: &'static [&'static str],
}

const RECORDERS: &[Recorder] = &[
    Recorder {
        program: "parec",
        args: &[
            "--device=@DEFAULT_MONITOR@",
            "--format=s16le",
            "--rate=48000",
            "--channels=2",
            "--raw",
            "--latency-msec=20",
            "--client-name=PeerDesk",
            "--stream-name=Remote session audio",
        ],
    },
    Recorder {
        program: "pw-record",
        args: &[
            "--raw",
            "--format=s16",
            "--rate=48000",
            "--channels=2",
            "--latency=20ms",
            // Record what the default sink plays instead of a microphone.
            "--properties={ stream.capture.sink = true }",
            "-",
        ],
    },
];

pub fn open() -> Result<Box<dyn Source>, String> {
    let mut failures = Vec::new();
    for r in RECORDERS {
        match ProcessSource::spawn(r) {
            Ok(s) => {
                tracing::info!("audio: capturing the default output through {}", r.program);
                return Ok(Box::new(s));
            }
            Err(e) => failures.push(format!("{}: {e}", r.program)),
        }
    }
    Err(format!("no usable recorder ({})", failures.join("; ")))
}

/// A recorder process and the thread reading its stdout.
struct ProcessSource {
    child: Child,
    program: &'static str,
    rx: Receiver<Vec<i16>>,
    /// Audio read during the start-up check, handed out first.
    first: Option<Vec<i16>>,
}

impl ProcessSource {
    fn spawn(r: &Recorder) -> Result<Self, String> {
        let mut child = Command::new(r.program)
            .args(r.args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut stdout = child.stdout.take().ok_or("no stdout")?;
        let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<i16>>(16);
        let reader = std::thread::Builder::new()
            .name("audio-recorder-pipe".into())
            .spawn(move || {
                let mut decoder = S16leDecoder::default();
                let mut buf = vec![0u8; CHUNK_BYTES];
                // Ends at EOF (the recorder exited or was killed) or when the
                // source, and with it the receiver, is gone.
                while let Ok(n) = stdout.read(&mut buf) {
                    if n == 0 || tx.send(decoder.decode(&buf[..n])).is_err() {
                        break;
                    }
                }
            });
        let mut source = Self { child, program: r.program, rx, first: None };
        if let Err(e) = reader {
            // Drop kills the child.
            return Err(format!("could not start the pipe reader: {e}"));
        }
        // A recorder that cannot reach a sound server exits at once. One
        // that is still running after the grace period (with or without
        // data yet: a monitor can be slow to start) is taken.
        match source.rx.recv_timeout(STARTUP_GRACE) {
            Ok(first) => source.first = Some(first),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                let status = source.child.wait().map(|s| s.to_string()).unwrap_or_default();
                return Err(format!("exited at start ({status})"));
            }
        }
        if let Ok(Some(status)) = source.child.try_wait() {
            return Err(format!("exited at start ({status})"));
        }
        Ok(source)
    }
}

impl Source for ProcessSource {
    fn read(&mut self, timeout: Duration) -> Result<Option<Vec<i16>>, String> {
        if let Some(first) = self.first.take() {
            return Ok(Some(first));
        }
        match self.rx.recv_timeout(timeout) {
            Ok(samples) => Ok(Some(samples)),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => {
                let status = self.child.wait().map(|s| s.to_string()).unwrap_or_default();
                Err(format!("{} stopped ({status})", self.program))
            }
        }
    }
}

impl Drop for ProcessSource {
    fn drop(&mut self) {
        // Closing the pipe ends the reader thread; reaping avoids a zombie.
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(script: &'static [&'static str]) -> Recorder {
        Recorder { program: "sh", args: script }
    }

    #[test]
    fn a_missing_recorder_is_refused() {
        let r = Recorder { program: "peerdesk-no-such-recorder", args: &[] };
        assert!(ProcessSource::spawn(&r).is_err());
    }

    #[test]
    fn a_recorder_that_exits_at_once_is_refused() {
        // What parec does when there is no sound server to talk to.
        let err = ProcessSource::spawn(&sh(&["-c", "exit 3"])).err().expect("accepted a dead recorder");
        assert!(err.contains("exited"), "{err}");
    }

    #[test]
    fn samples_are_read_from_the_recorder_pipe() {
        let mut s =
            ProcessSource::spawn(&sh(&["-c", r"printf '\001\000\002\000'; exec sleep 30"])).unwrap();
        let mut got = Vec::new();
        while got.len() < 2 {
            if let Some(chunk) = s.read(Duration::from_secs(2)).unwrap() {
                got.extend(chunk);
            }
        }
        assert_eq!(got, vec![1, 2]);
    }

    #[test]
    fn a_recorder_that_dies_mid_session_is_reported() {
        let mut s = ProcessSource::spawn(&sh(&["-c", "exec sleep 30"])).unwrap();
        let _ = s.child.kill();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            match s.read(Duration::from_millis(50)) {
                Err(e) => {
                    assert!(e.contains("stopped"), "{e}");
                    break;
                }
                Ok(_) => assert!(
                    std::time::Instant::now() < deadline,
                    "the dead recorder was never noticed"
                ),
            }
        }
    }

    #[test]
    fn dropping_the_source_ends_the_recorder() {
        // No leaked capture: the session's end takes the process with it.
        let s = ProcessSource::spawn(&sh(&["-c", "exec sleep 30"])).unwrap();
        let pid = s.child.id();
        assert!(std::path::Path::new(&format!("/proc/{pid}")).exists());
        drop(s);
        assert!(
            !std::path::Path::new(&format!("/proc/{pid}")).exists(),
            "the recorder outlived its source"
        );
    }
}
