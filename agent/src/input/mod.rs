pub mod keymap;
pub mod mouse;

use anyhow::Result;
#[cfg(feature = "gui-capture")]
use enigo::{
    Coordinate,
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
) -> Result<()> {
    let mut enigo = Enigo::new(&Settings::default())?;
    let mut held_mods: std::collections::HashSet<String> = std::collections::HashSet::new();
    // macOS hosts translate Ctrl<->Cmd so a Windows/Linux viewer's Ctrl+C copies.
    let translate_cmd = cfg!(target_os = "macos");
    let mut held: keymap::HeldKeys<enigo::Key> = keymap::HeldKeys::default();
    while let Some(event) = rx.recv().await {
        // Service helper: inject into whichever desktop has the input (the
        // lock, sign-in and UAC screens are on Winlogon).
        if secure_desktop {
            if let Some(name) = crate::desktop_switch::follow_input_desktop() {
                tracing::info!("input: input desktop is now {name}");
            }
        }
        let _ = match event {
            InputEvent::MouseMove { x, y } => {
                let b = *bounds_rx.borrow();
                #[cfg(windows)]
                {
                    mouse::move_abs(b.ox, b.oy, b.w, b.h, x, y);
                    Ok::<(), anyhow::Error>(())
                }
                #[cfg(not(windows))]
                {
                    let (px, py) = mouse::target_pixel(b.ox, b.oy, b.w, b.h, x, y);
                    enigo
                        .move_mouse(px, py, Coordinate::Abs)
                        .map_err(|e| anyhow::anyhow!("{e:?}"))
                }
            }
            // Browser MouseEvent.button is the W3C standard: 0=left, 1=middle, 2=right.
            InputEvent::MouseDown { button: 0 } => enigo
                .button(enigo::Button::Left, Press)
                .map_err(|e| anyhow::anyhow!("{e:?}")),
            InputEvent::MouseDown { button: 1 } => enigo
                .button(enigo::Button::Middle, Press)
                .map_err(|e| anyhow::anyhow!("{e:?}")),
            InputEvent::MouseDown { button: 2 } => enigo
                .button(enigo::Button::Right, Press)
                .map_err(|e| anyhow::anyhow!("{e:?}")),
            InputEvent::MouseDown { .. } => Ok(()),
            InputEvent::MouseUp { button: 0 } => enigo
                .button(enigo::Button::Left, Release)
                .map_err(|e| anyhow::anyhow!("{e:?}")),
            InputEvent::MouseUp { button: 1 } => enigo
                .button(enigo::Button::Middle, Release)
                .map_err(|e| anyhow::anyhow!("{e:?}")),
            InputEvent::MouseUp { button: 2 } => enigo
                .button(enigo::Button::Right, Release)
                .map_err(|e| anyhow::anyhow!("{e:?}")),
            InputEvent::MouseUp { .. } => Ok(()),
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
                if delta_x != 0 {
                    let _ = enigo
                        .scroll(delta_x, enigo::Axis::Horizontal)
                        .map_err(|e| anyhow::anyhow!("{e:?}"));
                }
                enigo
                    .scroll(delta_y, enigo::Axis::Vertical)
                    .map_err(|e| anyhow::anyhow!("{e:?}"))
            }
            InputEvent::ReleaseAll => {
                for p in held.drain() {
                    let _ = send_pressed(&mut enigo, p, Release);
                }
                held_mods.clear();
                Ok(())
            }
        };
    }
    // Input stopped (the agent is shutting down): release whatever is still held so no
    // key stays down on the host.
    for p in held.drain() {
        let _ = send_pressed(&mut enigo, p, Release);
    }
    Ok(())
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
            send_unicode_packet(c, dir == Release);
            Ok(())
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
fn send_unicode_packet(c: char, key_up: bool) {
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
}

#[cfg(all(feature = "gui-capture", not(windows)))]
fn wants_unicode_packet(_c: char) -> bool {
    false
}

#[cfg(all(feature = "gui-capture", not(windows)))]
fn send_unicode_packet(_c: char, _key_up: bool) {}

/// Headless build: no input injection (no enigo/X11). Drains the channel so the
/// sender never errors; the symbol exists only so the GUI-mode call site in
/// `lib.rs` compiles. Never spawned when the agent is in Terminal mode.
#[cfg(not(feature = "gui-capture"))]
pub async fn run(
    mut rx: Receiver<InputEvent>,
    _bounds_rx: tokio::sync::watch::Receiver<crate::display::DisplayBounds>,
    _secure_desktop: bool,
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
    }

    #[test]
    fn parses_key_down_event() {
        let json = r#"{"type":"key_down","key":"a"}"#;
        let event: InputEvent = serde_json::from_str(json).unwrap();
        assert!(matches!(event, InputEvent::KeyDown { key, .. } if key == "a"));
    }
}
