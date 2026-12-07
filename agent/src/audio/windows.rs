//! Windows: what the speakers play, through WASAPI loopback.
//!
//! cpal opens a WASAPI *render* endpoint for capture in loopback mode
//! (`AUDCLNT_STREAMFLAGS_LOOPBACK`) when asked for an input stream on an
//! output device, so this records the default playback device's mix.
//!
//! The stream runs in the device's shared-mode mix format (often 48 kHz
//! float, but 44.1 kHz, 96 kHz and 5.1/7.1 are all common); [`Converter`]
//! turns that into 48 kHz stereo.
//!
//! Where it runs: in the agent's own process. The CLI agent and the desktop
//! app run as the signed-in user. The Windows service never captures in
//! session 0: its session helper runs in the console session (see
//! `winservice::launch`), where the default render device is the one the
//! user hears.
//!
//! Loopback delivers nothing while nothing plays; the worker fills those gaps
//! with silence (see `IdlePad`).

use super::pcm::Converter;
use super::Source;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError};
use std::sync::Arc;
use std::time::Duration;

pub fn open() -> Result<Box<dyn Source>, String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or("no default playback device")?;
    let config = device
        .default_output_config()
        .map_err(|e| format!("no playback format: {e}"))?;
    let rate = config.sample_rate().0;
    let channels = config.channels();
    let format = config.sample_format();
    tracing::info!(
        "audio: loopback on '{}' ({} Hz, {} ch, {:?})",
        device.name().unwrap_or_default(),
        rate,
        channels,
        format
    );

    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<i16>>(32);
    let failed = Arc::new(AtomicBool::new(false));
    let failed_cb = Arc::clone(&failed);
    let on_error = move |e: cpal::StreamError| {
        // E.g. the device was unplugged or the default device changed. The
        // worker sees the flag, drops this stream and opens the new default.
        tracing::warn!("audio: loopback stream error: {}", e);
        failed_cb.store(true, Ordering::Release);
    };
    let mut conv = Converter::new(rate, channels);
    let stream_config: cpal::StreamConfig = config.into();
    let stream = match format {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &stream_config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| deliver(&tx, conv.convert_f32(data)),
            on_error,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &stream_config,
            move |data: &[i16], _: &cpal::InputCallbackInfo| deliver(&tx, conv.convert_i16(data)),
            on_error,
            None,
        ),
        cpal::SampleFormat::I32 => device.build_input_stream(
            &stream_config,
            move |data: &[i32], _: &cpal::InputCallbackInfo| {
                let as_f32: Vec<f32> = data.iter().map(|&s| s as f32 / 2_147_483_648.0).collect();
                deliver(&tx, conv.convert_f32(&as_f32))
            },
            on_error,
            None,
        ),
        other => return Err(format!("unsupported playback sample format {other:?}")),
    }
    .map_err(|e| format!("cannot open loopback capture: {e}"))?;
    stream.play().map_err(|e| format!("cannot start loopback capture: {e}"))?;
    Ok(Box::new(LoopbackSource { _stream: stream, rx, failed }))
}

/// Called on WASAPI's thread: never block it. A full queue means the worker
/// is behind, and dropping 10 ms of audio beats stalling the device.
fn deliver(tx: &SyncSender<Vec<i16>>, samples: Vec<i16>) {
    if let Err(TrySendError::Full(_)) = tx.try_send(samples) {
        tracing::trace!("audio: capture queue full, chunk dropped");
    }
}

struct LoopbackSource {
    /// Owned so capture lasts exactly as long as the source; dropping it
    /// stops the stream.
    _stream: cpal::Stream,
    rx: Receiver<Vec<i16>>,
    failed: Arc<AtomicBool>,
}

impl Source for LoopbackSource {
    fn read(&mut self, timeout: Duration) -> Result<Option<Vec<i16>>, String> {
        if self.failed.load(Ordering::Acquire) {
            return Err("loopback stream failed".into());
        }
        match self.rx.recv_timeout(timeout) {
            Ok(samples) => Ok(Some(samples)),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err("loopback stream ended".into()),
        }
    }
}
