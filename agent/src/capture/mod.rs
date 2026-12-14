pub mod gdi;
pub mod scale;

#[cfg(feature = "gui-capture")]
use anyhow::Result;
#[cfg(feature = "gui-capture")]
use std::time::Duration;
#[cfg(feature = "gui-capture")]
use xcap::Monitor;

pub struct FrameData {
    pub width: u32,
    pub height: u32,
    /// Raw RGBA bytes
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DisplayInfo {
    pub index: usize,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

/// Enumerate monitors in `Monitor::all()` order. The index is the position in
/// that vector and is reused verbatim by `run()` (capture) and
/// `display::resolve()` (input bounds), so a viewer's selected index always maps
/// to the same physical monitor everywhere. Never panics.
#[cfg(feature = "gui-capture")]
pub fn list_displays() -> Vec<DisplayInfo> {
    match Monitor::all() {
        Ok(monitors) => {
            tracing::info!("xcap enumerated {} monitor(s)", monitors.len());
            monitors
                .into_iter()
                .enumerate()
                .map(|(i, m)| {
                    let info = DisplayInfo {
                        index: i,
                        width: m.width().unwrap_or(0),
                        height: m.height().unwrap_or(0),
                        is_primary: m.is_primary().unwrap_or(i == 0),
                    };
                    tracing::info!(
                        "  monitor[{}] {}x{} pos=({},{}) primary={} name={:?}",
                        i,
                        info.width,
                        info.height,
                        m.x().unwrap_or(0),
                        m.y().unwrap_or(0),
                        info.is_primary,
                        m.name().unwrap_or_default(),
                    );
                    info
                })
                .collect()
        }
        Err(e) => {
            tracing::warn!("Could not enumerate monitors: {}", e);
            vec![]
        }
    }
}

/// Headless build: no capture stack, so no monitors are ever reported. This is
/// only reached in GUI-mode code paths that never run when the `gui-capture`
/// feature is off (the agent is forced to Terminal mode).
#[cfg(not(feature = "gui-capture"))]
pub fn list_displays() -> Vec<DisplayInfo> {
    Vec::new()
}

/// Pick the monitor at `index`, falling back to primary then the first.
#[cfg(feature = "gui-capture")]
fn pick_monitor(monitors: &[Monitor], index: usize) -> Result<Monitor> {
    if let Some(m) = monitors.get(index) {
        return Ok(m.clone());
    }
    monitors
        .iter()
        .find(|m| m.is_primary().unwrap_or(false))
        .or_else(|| monitors.first())
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("no monitors available to capture"))
}

#[cfg(feature = "gui-capture")]
pub fn capture_one_frame() -> Result<(u32, u32, Vec<u8>)> {
    let monitors = Monitor::all()?;
    // `monitors.len()` is always out of range -> pick_monitor falls back to primary.
    let monitor = pick_monitor(&monitors, monitors.len())?;
    let img = monitor.capture_image()?;
    let (w, h) = (img.width(), img.height());
    Ok((w, h, img.into_raw()))
}

#[cfg(feature = "gui-capture")]
pub async fn run(
    tx: tokio::sync::broadcast::Sender<std::sync::Arc<FrameData>>,
    initial_display_index: usize,
    mut switch_rx: tokio::sync::mpsc::Receiver<usize>,
    quality_rx: tokio::sync::watch::Receiver<crate::quality::QualitySettings>,
    secure_desktop: bool,
) -> Result<()> {
    use std::sync::mpsc::TryRecvError as StdTryRecv;
    use tokio::sync::mpsc::error::TryRecvError as TokTryRecv;

    // The service helper (LocalSystem) cannot use Windows Graphics Capture.
    #[cfg(windows)]
    if secure_desktop {
        return gdi_capture(tx, initial_display_index, switch_rx, quality_rx).await;
    }
    #[cfg(not(windows))]
    let _ = secure_desktop;

    let mut display_index = initial_display_index;

    loop {
        if ON_DEMAND && tx.receiver_count() == 0 {
            match switch_rx.try_recv() {
                Ok(idx) => display_index = idx,
                Err(TokTryRecv::Empty) => tokio::time::sleep(Duration::from_millis(50)).await,
                Err(TokTryRecv::Disconnected) => return Ok(()),
            }
            continue;
        }
        let monitors = match Monitor::all() {
            Ok(m) if !m.is_empty() => m,
            Ok(_) => {
                tracing::warn!("no monitors enumerated; retrying shortly");
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            }
            Err(e) => {
                tracing::warn!("Monitor::all failed ({}); retrying shortly", e);
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            }
        };
        let monitor = pick_monitor(&monitors, display_index)?;

        // Prefer the streaming recorder (WGC/ScreenCaptureKit/X11). Fall back to
        // paced screenshots if the recorder won't initialise on this platform.
        let (recorder, frame_rx) = match monitor.video_recorder() {
            Ok(pair) => pair,
            Err(e) => {
                tracing::warn!(
                    "video_recorder init failed ({}); using screenshot fallback",
                    e
                );
                match screenshot_capture(&monitor, &tx, &mut switch_rx, &quality_rx).await {
                    Some(new_index) => {
                        display_index = new_index;
                        continue;
                    }
                    None if ON_DEMAND && !switch_rx.is_closed() => continue,
                    None => return Ok(()), // switch channel closed -> shut down
                }
            }
        };
        if let Err(e) = recorder.start() {
            tracing::warn!("recorder.start failed ({}); using screenshot fallback", e);
            match screenshot_capture(&monitor, &tx, &mut switch_rx, &quality_rx).await {
                Some(new_index) => {
                    display_index = new_index;
                    continue;
                }
                None if ON_DEMAND && !switch_rx.is_closed() => continue,
                None => return Ok(()),
            }
        }

        let mut next_index: Option<usize> = None;
        // The picture as it is now: a still screen brings no new frame, and
        // whoever just connected has to see it all the same.
        let mut shown: Option<std::sync::Arc<FrameData>> = None;
        let mut sent_at = std::time::Instant::now();
        let mut blind = false;
        'capture: loop {
            if ON_DEMAND && tx.receiver_count() == 0 {
                tracing::info!("capture: nobody is watching any more");
                break 'capture;
            }
            // 1) Honour a display switch request.
            match switch_rx.try_recv() {
                Ok(idx) => {
                    tracing::info!("Switching capture to display {}", idx);
                    next_index = Some(idx);
                    break 'capture;
                }
                Err(TokTryRecv::Empty) => {}
                Err(TokTryRecv::Disconnected) => {
                    drop(frame_rx);
                    let _ = recorder.stop();
                    return Ok(());
                }
            }

            // 2) Drain to the freshest frame so latency never backs up.
            let mut latest = None;
            loop {
                match frame_rx.try_recv() {
                    Ok(f) => latest = Some(f),
                    Err(StdTryRecv::Empty) => break,
                    Err(StdTryRecv::Disconnected) => break 'capture, // rebuild recorder
                }
            }

            match latest {
                Some(frame) => {
                    let started = std::time::Instant::now();
                    let (w, h) = (frame.width, frame.height);
                    let q = *quality_rx.borrow();
                    let (dw, dh) = scale::target_dims(w, h, q.max_height);
                    let (out_w, out_h, data) = if (dw, dh) != (w, h) {
                        (dw, dh, scale::downscale_8888(&frame.raw, w, h, dw, dh))
                    } else {
                        (w, h, frame.raw)
                    };
                    if shown.is_none() {
                        tracing::info!("capture: first frame {w}x{h}, sent as {out_w}x{out_h}");
                    }
                    let frame = std::sync::Arc::new(FrameData { width: out_w, height: out_h, data });
                    shown = Some(std::sync::Arc::clone(&frame));
                    let _ = tx.send(frame);
                    sent_at = std::time::Instant::now();
                    tokio::time::sleep(frame_gap(q.fps, started)).await;
                }
                None => {
                    match &shown {
                        Some(frame) if sent_at.elapsed() >= STILL_EVERY => {
                            let _ = tx.send(std::sync::Arc::clone(frame));
                            sent_at = std::time::Instant::now();
                        }
                        None if ON_DEMAND && sent_at.elapsed() >= NO_FRAME_AFTER => {
                            blind = true;
                            break 'capture;
                        }
                        _ => {}
                    }
                    tokio::time::sleep(Duration::from_millis(8)).await;
                }
            }
        }

        // Before stopping: the recorder may be handing over a frame, and its
        // stop waits for that to end.
        drop(frame_rx);
        let _ = recorder.stop();
        if blind {
            tracing::warn!("the screen recorder gives no frames; using screenshots");
            match screenshot_capture(&monitor, &tx, &mut switch_rx, &quality_rx).await {
                Some(idx) => next_index = Some(idx),
                None if switch_rx.is_closed() => return Ok(()),
                None => {}
            }
        }
        if let Some(idx) = next_index {
            display_index = idx;
        }
    }
}

/// Record only while someone watches. macOS shows that the screen is being
/// recorded for as long as it is, and a recording started before it was
/// allowed stays empty afterwards.
#[cfg(feature = "gui-capture")]
const ON_DEMAND: bool = cfg!(target_os = "macos");

/// How often a screen on which nothing moves is sent again.
#[cfg(feature = "gui-capture")]
const STILL_EVERY: Duration = Duration::from_secs(1);

/// A recorder that started and brought nothing for this long will not.
#[cfg(feature = "gui-capture")]
const NO_FRAME_AFTER: Duration = Duration::from_secs(3);

/// Headless build: capture is never started (the agent runs in Terminal mode),
/// but the symbol must exist for the GUI-mode call site in `lib.rs` to compile.
#[cfg(not(feature = "gui-capture"))]
pub async fn run(
    _tx: tokio::sync::broadcast::Sender<std::sync::Arc<FrameData>>,
    _initial_display_index: usize,
    _switch_rx: tokio::sync::mpsc::Receiver<usize>,
    _quality_rx: tokio::sync::watch::Receiver<crate::quality::QualitySettings>,
    _secure_desktop: bool,
) -> anyhow::Result<()> {
    Ok(())
}

/// Longest gap between two input-desktop checks in the GDI loop.
#[cfg(all(windows, feature = "gui-capture"))]
const DESKTOP_POLL_MS: u64 = 250;

/// Paced GDI capture of the selected monitor (service helper), following the
/// input desktop (Default, Winlogon) before every frame. Monitor
/// geometry comes from the same `Monitor::all()` order as `list_displays`, and
/// is re-read on a display switch or a failed frame (resolution change).
#[cfg(all(windows, feature = "gui-capture"))]
async fn gdi_capture(
    tx: tokio::sync::broadcast::Sender<std::sync::Arc<FrameData>>,
    mut display_index: usize,
    mut switch_rx: tokio::sync::mpsc::Receiver<usize>,
    quality_rx: tokio::sync::watch::Receiver<crate::quality::QualitySettings>,
) -> Result<()> {
    use tokio::sync::mpsc::error::TryRecvError as TokTryRecv;
    let rect_of = |index: usize| -> Option<(i32, i32, u32, u32)> {
        let monitors = Monitor::all().ok()?;
        let m = pick_monitor(&monitors, index).ok()?;
        Some((m.x().ok()?, m.y().ok()?, m.width().ok()?, m.height().ok()?))
    };
    use crate::desktop_switch::follow_input_desktop;
    tracing::info!("capture: GDI (service helper)");
    let mut rect = None;
    let mut failing = false;
    let mut last_size = (0, 0);
    loop {
        // Lock screen, sign-in and UAC live on the Winlogon desktop: capture
        // whichever desktop has the input. Checked before every frame.
        if let Some(name) = follow_input_desktop() {
            tracing::info!("capture: input desktop is now {name}");
            rect = None;
        }
        match switch_rx.try_recv() {
            Ok(idx) => {
                tracing::info!("Switching capture to display {}", idx);
                display_index = idx;
                rect = None;
            }
            Err(TokTryRecv::Empty) => {}
            Err(TokTryRecv::Disconnected) => return Ok(()),
        }
        if rect.is_none() {
            rect = rect_of(display_index);
        }
        let started = std::time::Instant::now();
        let frame = match rect {
            Some((x, y, w, h)) => gdi::capture_rect(x, y, w, h),
            None => Err(anyhow::anyhow!("no monitor to capture")),
        };
        match frame {
            Ok(f) => {
                if failing {
                    tracing::info!("GDI capture recovered");
                    failing = false;
                }
                if (f.width, f.height) != last_size {
                    last_size = (f.width, f.height);
                    tracing::info!("capture: GDI frame {}x{}", f.width, f.height);
                }
                let q = *quality_rx.borrow();
                let (dw, dh) = scale::target_dims(f.width, f.height, q.max_height);
                let f = if (dw, dh) != (f.width, f.height) {
                    FrameData {
                        width: dw,
                        height: dh,
                        data: scale::downscale_8888(&f.data, f.width, f.height, dw, dh),
                    }
                } else {
                    f
                };
                let _ = tx.send(std::sync::Arc::new(f));
                // Sleep in slices of at most 250 ms so a desktop switch is
                // picked up quickly even at a low frame rate.
                let mut left = frame_gap(q.fps, started).as_millis() as u64;
                while left > DESKTOP_POLL_MS {
                    tokio::time::sleep(Duration::from_millis(DESKTOP_POLL_MS)).await;
                    left -= DESKTOP_POLL_MS;
                    if let Some(name) = follow_input_desktop() {
                        tracing::info!("capture: input desktop is now {name}");
                        rect = None;
                        left = 0;
                    }
                }
                tokio::time::sleep(Duration::from_millis(left)).await;
            }
            Err(e) => {
                // The input desktop switched during the frame: not a failure,
                // retry at once on the new desktop.
                if let Some(name) = follow_input_desktop() {
                    tracing::info!("capture: input desktop is now {name}");
                    rect = None;
                    continue;
                }
                // Log the first failure of a run, not every retry.
                if !failing {
                    tracing::warn!("GDI capture failed: {}", e);
                    failing = true;
                }
                rect = None;
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

/// Paced screenshot fallback for platforms where `video_recorder()` fails.
/// Returns `Some(new_index)` to switch displays, or `None` if the switch channel
/// closed (shut down) or, with `ON_DEMAND`, nobody watches any more.
#[cfg(feature = "gui-capture")]
async fn screenshot_capture(
    monitor: &Monitor,
    tx: &tokio::sync::broadcast::Sender<std::sync::Arc<FrameData>>,
    switch_rx: &mut tokio::sync::mpsc::Receiver<usize>,
    quality_rx: &tokio::sync::watch::Receiver<crate::quality::QualitySettings>,
) -> Option<usize> {
    use tokio::sync::mpsc::error::TryRecvError as TokTryRecv;
    loop {
        match switch_rx.try_recv() {
            Ok(idx) => return Some(idx),
            Err(TokTryRecv::Empty) => {}
            Err(TokTryRecv::Disconnected) => return None,
        }
        if ON_DEMAND && tx.receiver_count() == 0 {
            return None;
        }
        let started = std::time::Instant::now();
        match monitor.capture_image() {
            Ok(img) => {
                let (w, h) = (img.width(), img.height());
                let q = *quality_rx.borrow();
                let raw = img.into_raw();
                let (dw, dh) = scale::target_dims(w, h, q.max_height);
                let (out_w, out_h, data) = if (dw, dh) != (w, h) {
                    (dw, dh, scale::downscale_8888(&raw, w, h, dw, dh))
                } else {
                    (w, h, raw)
                };
                let _ = tx.send(std::sync::Arc::new(FrameData {
                    width: out_w,
                    height: out_h,
                    data,
                }));
                tokio::time::sleep(frame_gap(q.fps, started)).await;
            }
            Err(e) => {
                tracing::warn!("capture_image failed: {}", e);
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

/// How long to wait before the next frame so frames start `1000 / fps` ms
/// apart. The time already spent capturing and scaling this frame counts:
/// sleeping a full frame interval after the work stretched every frame by
/// the capture time, and a 30 fps request on a host that needs 40 ms per
/// capture came out near 14 fps.
pub fn frame_gap(fps: u32, started: std::time::Instant) -> std::time::Duration {
    std::time::Duration::from_millis(1000 / fps.max(1) as u64).saturating_sub(started.elapsed())
}

#[cfg(test)]
mod tests {
    #[test]
    fn frame_gap_subtracts_the_time_already_spent() {
        let started = std::time::Instant::now() - std::time::Duration::from_millis(20);
        let gap = super::frame_gap(30, started);
        assert!(gap <= std::time::Duration::from_millis(14), "{gap:?}");
        let late = std::time::Instant::now() - std::time::Duration::from_millis(50);
        assert_eq!(super::frame_gap(30, late), std::time::Duration::ZERO);
    }

    #[cfg(feature = "gui-capture")]
    #[test]
    fn frame_has_correct_dimensions() {
        // Capture needs a real display; skip headless CI.
        if std::env::var("DISPLAY").is_err() {
            eprintln!("skip: no DISPLAY set");
            return;
        }
        let (width, height, frame) = match super::capture_one_frame() {
            Ok(f) => f,
            Err(e) => {
                eprintln!("skip: capture unavailable ({e})");
                return;
            }
        };
        assert!(width > 0 && height > 0);
        assert_eq!(frame.len(), (width * height * 4) as usize);
    }

    #[test]
    fn list_displays_does_not_panic() {
        // May be empty in headless CI or the headless build; must never panic.
        let _ = super::list_displays();
    }
}
