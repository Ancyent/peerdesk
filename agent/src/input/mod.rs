pub mod keymap;
pub mod mouse;
pub mod own_pointer;

use anyhow::Result;
#[cfg(all(feature = "gui-capture", not(windows)))]
use enigo::Coordinate;
#[cfg(feature = "gui-capture")]
use enigo::{
    Direction::{Press, Release},
    Enigo, Keyboard, Mouse, Settings,
};
use serde::Deserialize;
use tokio::sync::mpsc::Receiver;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum InputEvent {
    MouseMove { x: f32, y: f32 },
    MouseDown { button: u8 },
    MouseUp { button: u8 },
    KeyDown {
        key: String,
        #[serde(default)]
        code: String,
    },
    KeyUp {
        key: String,
        #[serde(default)]
        code: String,
    },
    Scroll { delta_x: i32, delta_y: i32 },
    /// The viewer's pointer is no longer over the picture. Only from a viewer
    /// with a pointer of its own.
    PointerLeft,
    /// Whether the viewer has a pointer of its own (`own_pointer`). It comes
    /// over the `control` channel, and as `false` with every new session.
    #[serde(skip)]
    OwnPointer(bool),
    /// Sent by the agent itself when the viewer goes away (input channel
    /// closed, connection lost): release every key the session still holds.
    /// The input loop outlives sessions, so it cannot wait for its own end.
    #[serde(skip)]
    ReleaseAll,
}

#[cfg(feature = "gui-capture")]
pub async fn run(
    mut rx: Receiver<InputEvent>,
    bounds_rx: tokio::sync::watch::Receiver<crate::display::DisplayBounds>,
    secure_desktop: bool,
    gate: std::sync::Arc<crate::session_gate::SessionGate>,
) -> Result<()> {
    let mut enigo = Enigo::new(&Settings::default())?;
    let mut held_mods: std::collections::HashSet<String> = std::collections::HashSet::new();
    // macOS hosts translate Ctrl<->Cmd so a Windows/Linux viewer's Ctrl+C copies.
    let translate_cmd = cfg!(target_os = "macos");
    let mut held: keymap::HeldKeys<enigo::Key> = keymap::HeldKeys::default();
    let mut held_buttons = HeldButtons::default();
    let mut refused = false;
    let mut own = own_pointer::OwnPointer::default();
    loop {
        let event = tokio::select! {
            event = rx.recv() => match event {
                Some(event) => Some(event),
                None => break,
            },
            _ = tokio::time::sleep(own_pointer::TICK), if own.waits() => None,
        };
        let now = std::time::Instant::now();
        // Service helper: inject into whichever desktop has the input (the
        // lock, sign-in and UAC screens are on Winlogon).
        if secure_desktop {
            if let Some(name) = crate::desktop_switch::follow_input_desktop() {
                tracing::info!("input: input desktop is now {name}");
            }
        }
        // With every event too: a mouse that keeps moving leaves no pause.
        if own.waits() {
            own.tick(now, &mut Pointer(&mut enigo));
        }
        let Some(event) = event else { continue };
        let done = match event {
            InputEvent::MouseMove { x, y } if own.is_on() => {
                let b = *bounds_rx.borrow();
                own.moved(mouse::target_pixel(b.ox, b.oy, b.w, b.h, x, y), now, &mut Pointer(&mut enigo));
                Ok(())
            }
            InputEvent::PointerLeft => {
                own.left(&mut Pointer(&mut enigo));
                Ok(())
            }
            InputEvent::OwnPointer(on) => {
                own.set(on, &mut Pointer(&mut enigo));
                Ok(())
            }
            InputEvent::MouseMove { x, y } => {
                let b = *bounds_rx.borrow();
                let (px, py) = mouse::target_pixel(b.ox, b.oy, b.w, b.h, x, y);
                #[cfg(windows)]
                {
                    mouse::move_to(px, py);
                    Ok::<(), anyhow::Error>(())
                }
                #[cfg(not(windows))]
                {
                    enigo
                        .move_mouse(px, py, Coordinate::Abs)
                        .map_err(|e| anyhow::anyhow!("{e:?}"))
                }
            }
            // It would land wherever the person here has theirs.
            InputEvent::MouseDown { .. } | InputEvent::Scroll { .. } if own.is_on() && own.spot().is_none() => Ok(()),
            // Browser MouseEvent.button is the W3C standard: 0=left, 1=middle, 2=right.
            InputEvent::MouseDown { button } => match enigo_button(button) {
                Some(b) => {
                    if own.is_on() {
                        own.take(&mut Pointer(&mut enigo));
                    }
                    held_buttons.press(button);
                    enigo.button(b, Press).map_err(|e| anyhow::anyhow!("{e:?}"))
                }
                None => Ok(()),
            },
            InputEvent::MouseUp { button } => match enigo_button(button) {
                Some(b) => {
                    held_buttons.release(button);
                    let up = enigo.button(b, Release).map_err(|e| anyhow::anyhow!("{e:?}"));
                    if held_buttons.is_empty() {
                        own.done(now);
                    }
                    up
                }
                None => Ok(()),
            },
            // Windows takes this one from a service only, never as keys. The
            // keys already down are let go first: their releases would land on
            // the security screen.
            #[cfg(windows)]
            InputEvent::KeyDown { ref key, .. }
                if secure_desktop
                    && crate::winservice::sas::completes(key, held_mods.iter().map(String::as_str)) =>
            {
                release_all(&mut enigo, &mut held, &mut held_buttons);
                held_mods.clear();
                if let Err(e) = crate::winservice::sas::request() {
                    tracing::warn!("Ctrl+Alt+Delete: {e:#}");
                }
                Ok(())
            }
            InputEvent::KeyDown { ref key, ref code } => {
                if keymap::is_shortcut_modifier(code) {
                    held_mods.insert(code.clone());
                }
                let modifier_held = !held_mods.is_empty();
                match keymap::resolve(code, key, modifier_held, translate_cmd) {
                    Some(k) => {
                        let p = match k {
                            enigo::Key::Unicode(c) if wants_unicode_packet(c) => keymap::Pressed::Packet(c),
                            k => keymap::Pressed::Key(k),
                        };
                        if let Some(old) = held.press(keymap::HeldKeys::<enigo::Key>::id(code, key), p) {
                            let _ = send_pressed(&mut enigo, old, Release);
                        }
                        send_pressed(&mut enigo, p, Press)
                    }
                    None => Ok(()),
                }
            }
            InputEvent::KeyUp { ref key, ref code } => {
                let modifier_held = !held_mods.is_empty();
                // Undo exactly what the press did; the key may read differently
                // now that Shift changed. Unrecorded releases resolve as before.
                let res = match held.release(&keymap::HeldKeys::<enigo::Key>::id(code, key)) {
                    Some(p) => send_pressed(&mut enigo, p, Release),
                    None => match keymap::resolve(code, key, modifier_held, translate_cmd) {
                        Some(enigo::Key::Unicode(c)) if wants_unicode_packet(c) => Ok(()),
                        Some(k) => enigo.key(k, Release).map_err(|e| anyhow::anyhow!("{e:?}")),
                        None => Ok(()),
                    },
                };
                if keymap::is_shortcut_modifier(code) {
                    held_mods.remove(code);
                }
                res
            }
            InputEvent::Scroll { delta_x, delta_y } => {
                if own.is_on() {
                    own.take(&mut Pointer(&mut enigo));
                }
                if delta_x != 0 {
                    let _ = enigo
                        .scroll(delta_x, enigo::Axis::Horizontal)
                        .map_err(|e| anyhow::anyhow!("{e:?}"));
                }
                let turned = enigo
                    .scroll(delta_y, enigo::Axis::Vertical)
                    .map_err(|e| anyhow::anyhow!("{e:?}"));
                if held_buttons.is_empty() {
                    own.done(now);
                }
                turned
            }
            InputEvent::ReleaseAll => {
                release_all(&mut enigo, &mut held, &mut held_buttons);
                held_mods.clear();
                // The session may go on: the choice stays.
                own.set(own.is_on(), &mut Pointer(&mut enigo));
                Ok(())
            }
        };
        gate.show_pointer(own.spot());
        // Once: a system that refuses one event mostly refuses them all.
        if let Err(e) = done {
            if !std::mem::replace(&mut refused, true) {
                tracing::warn!("the system did not take an input event: {e:#}");
            }
        }
    }
    // Input stopped (the agent is shutting down): release whatever is still held so no
    // key or button stays down on the host.
    release_all(&mut enigo, &mut held, &mut held_buttons);
    own.give_back(&mut Pointer(&mut enigo));
    gate.show_pointer(None);
    Ok(())
}

#[cfg(feature = "gui-capture")]
struct Pointer<'a>(&'a mut Enigo);

#[cfg(feature = "gui-capture")]
impl own_pointer::Hand for Pointer<'_> {
    fn at(&self) -> Option<own_pointer::Point> {
        self.0.location().ok()
    }

    fn go(&mut self, to: own_pointer::Point) {
        #[cfg(windows)]
        mouse::move_to(to.0, to.1);
        #[cfg(not(windows))]
        let _ = self.0.move_mouse(to.0, to.1, Coordinate::Abs);
        // A click lands where the system says the pointer is, and it says so a
        // moment after the move.
        for _ in 0..20 {
            match self.at() {
                Some(at) if (at.0 - to.0).abs() > 1 || (at.1 - to.1).abs() > 1 => {
                    std::thread::sleep(std::time::Duration::from_millis(2));
                }
                _ => return,
            }
        }
    }

    fn put_back(&mut self, to: own_pointer::Point) {
        // To the pixel: `move_to` rounds, and it would creep away click by click.
        #[cfg(windows)]
        // SAFETY: two numbers.
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::SetCursorPos(to.0, to.1);
        }
        #[cfg(not(windows))]
        let _ = self.0.move_mouse(to.0, to.1, Coordinate::Abs);
    }
}

/// Releases every key and mouse button this input path still holds.
#[cfg(feature = "gui-capture")]
fn release_all(
    enigo: &mut Enigo,
    held: &mut keymap::HeldKeys<enigo::Key>,
    held_buttons: &mut HeldButtons,
) {
    for p in held.drain() {
        let _ = send_pressed(enigo, p, Release);
    }
    for b in held_buttons.drain().into_iter().filter_map(enigo_button) {
        let _ = enigo.button(b, Release);
    }
}

/// The viewer's W3C button number as an enigo button (0=left, 1=middle, 2=right).
#[cfg(feature = "gui-capture")]
fn enigo_button(button: u8) -> Option<enigo::Button> {
    match button {
        0 => Some(enigo::Button::Left),
        1 => Some(enigo::Button::Middle),
        2 => Some(enigo::Button::Right),
        _ => None,
    }
}

/// Mouse buttons pressed through this input path (W3C numbers 0..=7), so a
/// viewer that goes away mid-drag never leaves a button down on the host.
#[derive(Debug, Default)]
pub struct HeldButtons(u8);

impl HeldButtons {
    fn bit(button: u8) -> u8 {
        if button < 8 {
            1 << button
        } else {
            0
        }
    }

    pub fn press(&mut self, button: u8) {
        self.0 |= Self::bit(button);
    }

    pub fn release(&mut self, button: u8) {
        self.0 &= !Self::bit(button);
    }

    pub fn is_empty(&self) -> bool {
        self.0 == 0
    }

    /// Takes every held button (ascending), for releasing them all.
    pub fn drain(&mut self) -> Vec<u8> {
        let held = std::mem::take(&mut self.0);
        (0..8).filter(|b| held & (1 << b) != 0).collect()
    }
}

/// Presses or releases a recorded key the way it was pressed.
#[cfg(feature = "gui-capture")]
fn send_pressed(
    enigo: &mut Enigo,
    p: keymap::Pressed<enigo::Key>,
    dir: enigo::Direction,
) -> Result<()> {
    match p {
        keymap::Pressed::Packet(c) => {
            send_unicode_packet(enigo, c, dir == Release)
        }
        keymap::Pressed::Key(k) => enigo.key(k, dir).map_err(|e| anyhow::anyhow!("{e:?}")),
    }
}

/// True when `c` must go as a Unicode packet (`KEYEVENTF_UNICODE`) because
/// enigo cannot map it to a key on the current layout (see
/// `keymap::needs_unicode_packet`). The packet does not depend on the Shift
/// state, so a held Shift does not change it.
#[cfg(all(feature = "gui-capture", windows))]
fn wants_unicode_packet(c: char) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::VkKeyScanW;
    if c.is_control() {
        return false;
    }
    let mut buf = [0u16; 2];
    let units = c.encode_utf16(&mut buf);
    // A character outside the BMP never maps to a single key.
    units.len() != 1 || keymap::needs_unicode_packet(unsafe { VkKeyScanW(units[0]) })
}

#[cfg(all(feature = "gui-capture", windows))]
fn send_unicode_packet(_: &mut Enigo, c: char, key_up: bool) -> Result<()> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    };
    let mut buf = [0u16; 2];
    let units = c.encode_utf16(&mut buf);
    let flags = KEYEVENTF_UNICODE | if key_up { KEYEVENTF_KEYUP } else { 0 };
    let inputs: Vec<INPUT> = units
        .iter()
        .map(|&u| {
            let mut i: INPUT = unsafe { std::mem::zeroed() };
            i.r#type = INPUT_KEYBOARD;
            i.Anonymous.ki = KEYBDINPUT { wVk: 0, wScan: u, dwFlags: flags, time: 0, dwExtraInfo: 0 };
            i
        })
        .collect();
    let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    if sent == 0 {
        tracing::debug!(
            "SendInput(unicode {c:?}, up={key_up}) failed: {}",
            std::io::Error::last_os_error()
        );
    }
    Ok(())
}

/// Always, on a Mac: to find a character's key enigo asks the keyboard layout,
/// which macOS answers on the main thread only and kills the app elsewhere.
#[cfg(all(feature = "gui-capture", target_os = "macos"))]
fn wants_unicode_packet(_c: char) -> bool {
    true
}

/// The character as text: one event says it all, so letting go says nothing.
#[cfg(all(feature = "gui-capture", target_os = "macos"))]
fn send_unicode_packet(enigo: &mut Enigo, c: char, key_up: bool) -> Result<()> {
    if key_up {
        return Ok(());
    }
    enigo.text(&c.to_string()).map_err(|e| anyhow::anyhow!("{e:?}"))
}

#[cfg(all(feature = "gui-capture", not(any(windows, target_os = "macos"))))]
fn wants_unicode_packet(_c: char) -> bool {
    false
}

#[cfg(all(feature = "gui-capture", not(any(windows, target_os = "macos"))))]
fn send_unicode_packet(_: &mut Enigo, _c: char, _key_up: bool) -> Result<()> {
    Ok(())
}

/// Headless build: no input injection (no enigo/X11). Drains the channel so the
/// sender never errors; the symbol exists only so the GUI-mode call site in
/// `lib.rs` compiles. Never spawned when the agent is in Terminal mode.
#[cfg(not(feature = "gui-capture"))]
pub async fn run(
    mut rx: Receiver<InputEvent>,
    _bounds_rx: tokio::sync::watch::Receiver<crate::display::DisplayBounds>,
    _secure_desktop: bool,
    _gate: std::sync::Arc<crate::session_gate::SessionGate>,
) -> Result<()> {
    while rx.recv().await.is_some() {}
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_mouse_move_event() {
        let json = r#"{"type":"mouse_move","x":0.5,"y":0.25}"#;
        let event: InputEvent = serde_json::from_str(json).unwrap();
        assert!(matches!(event, InputEvent::MouseMove { x, y } if x == 0.5 && y == 0.25));
    }

    #[test]
    fn viewers_cannot_send_release_all() {
        assert!(serde_json::from_str::<InputEvent>(r#"{"type":"release_all"}"#).is_err());
        assert!(matches!(serde_json::from_str(r#"{"type":"pointer_left"}"#), Ok(InputEvent::PointerLeft)));
    }

    #[test]
    fn held_buttons_track_press_and_release() {
        let mut h = HeldButtons::default();
        h.press(0);
        h.press(2);
        h.press(2); // repeated down: still one record
        h.release(0);
        assert_eq!(h.drain(), vec![2]);
        assert_eq!(h.drain(), Vec::<u8>::new(), "drain empties the record");
    }

    #[test]
    fn held_buttons_release_all_returns_every_button() {
        let mut h = HeldButtons::default();
        for b in [2, 0, 1] {
            h.press(b);
        }
        assert_eq!(h.drain(), vec![0, 1, 2]);
    }

    #[test]
    fn held_buttons_ignore_out_of_range_and_unpressed() {
        let mut h = HeldButtons::default();
        h.press(200);
        h.release(1); // never pressed
        assert!(h.drain().is_empty());
    }

    #[test]
    fn parses_key_down_event() {
        let json = r#"{"type":"key_down","key":"a"}"#;
        let event: InputEvent = serde_json::from_str(json).unwrap();
        assert!(matches!(event, InputEvent::KeyDown { key, .. } if key == "a"));
    }
}
