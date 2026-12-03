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
                    Some(k) => enigo.key(k, Press).map_err(|e| anyhow::anyhow!("{e:?}")),
                    None => Ok(()),
                }
            }
            InputEvent::KeyUp { ref key, ref code } => {
                let modifier_held = !held_mods.is_empty();
                let res = match keymap::resolve(code, key, modifier_held, translate_cmd) {
                    Some(k) => enigo.key(k, Release).map_err(|e| anyhow::anyhow!("{e:?}")),
                    None => Ok(()),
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
        };
    }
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
    fn parses_key_down_event() {
        let json = r#"{"type":"key_down","key":"a"}"#;
        let event: InputEvent = serde_json::from_str(json).unwrap();
        assert!(matches!(event, InputEvent::KeyDown { key, .. } if key == "a"));
    }
}
