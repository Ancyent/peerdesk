//! What macOS has to allow before others can see and use this Mac. The app asks
//! once for each, with macOS's own question, which leads to the right page of
//! System Settings; after that the button opens that page itself.

use std::sync::atomic::AtomicBool;
#[cfg(target_os = "macos")]
use {std::sync::atomic::Ordering, tauri::Manager};

#[derive(serde::Serialize)]
pub struct MacPermissions {
    /// "Screen Recording".
    screen: bool,
    /// "Accessibility".
    control: bool,
    /// Allowed now, but it counts once the app is opened again.
    reopen: bool,
    /// Asked for since the app was opened, and not yet counted.
    screen_asked: bool,
    control_asked: bool,
}

#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum MacPermission {
    Screen,
    Control,
}

static SCREEN_ASKED: AtomicBool = AtomicBool::new(false);
static CONTROL_ASKED: AtomicBool = AtomicBool::new(false);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn asked(what: MacPermission) -> &'static AtomicBool {
    match what {
        MacPermission::Screen => &SCREEN_ASKED,
        MacPermission::Control => &CONTROL_ASKED,
    }
}

/// `None` on other systems: they ask for nothing of the kind.
#[tauri::command]
pub fn mac_permissions() -> Option<MacPermissions> {
    #[cfg(target_os = "macos")]
    return Some(MacPermissions {
        screen: peerdesk_agent::macos::can_show_screen(),
        control: peerdesk_agent::macos::can_control(),
        reopen: peerdesk_agent::macos::control_needs_reopening(),
        screen_asked: SCREEN_ASKED.load(Ordering::Relaxed),
        control_asked: CONTROL_ASKED.load(Ordering::Relaxed),
    });
    #[cfg(not(target_os = "macos"))]
    None
}

/// What one press of "Allow" does.
#[derive(Debug, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum Step {
    /// macOS asks, in its own window, which leads to System Settings.
    Ask,
    /// macOS has asked before and will not again: straight to the page.
    OpenPage,
    /// What was on the list could not be cleared, so macOS may not ask: both.
    AskAndOpenPage,
}

/// The first press in a run clears what macOS remembers of this app for that
/// permission, so that it asks again. An earlier build, signed differently, can
/// sit on the list switched on without counting for this one; the person sees
/// it on and has no way to tell. `cleared` runs only on that first press.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn step(first: bool, cleared: impl FnOnce() -> bool) -> Step {
    if !first {
        Step::OpenPage
    } else if cleared() {
        Step::Ask
    } else {
        Step::AskAndOpenPage
    }
}

/// Has macOS ask, or opens its page in System Settings: one of them, never both.
#[tauri::command]
pub fn mac_allow(app: tauri::AppHandle, what: MacPermission) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use peerdesk_agent::macos;
        let (service, page, allowed) = match what {
            MacPermission::Screen => ("ScreenCapture", "Privacy_ScreenCapture", macos::can_show_screen()),
            MacPermission::Control => ("Accessibility", "Privacy_Accessibility", macos::control_listed()),
        };
        let first = !asked(what).swap(true, Ordering::Relaxed);
        let step = step(first && !allowed, || forget(service, &app.config().identifier));
        tracing::info!(?step, service, allowed, "asking macOS");
        if step != Step::OpenPage {
            match what {
                MacPermission::Screen => macos::ask_to_show_screen(),
                MacPermission::Control => macos::ask_to_control(),
            }
        }
        if step == Step::Ask {
            return Ok(());
        }
        std::process::Command::new("/usr/bin/open")
            .arg(format!("x-apple.systempreferences:com.apple.preference.security?{page}"))
            .spawn()
            .map(drop)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, what);
        Err("only on a Mac".into())
    }
}

/// Takes this app off one of macOS's lists, so the next question is asked anew.
#[cfg(target_os = "macos")]
fn forget(service: &str, bundle: &str) -> bool {
    std::process::Command::new("/usr/bin/tccutil")
        .args(["reset", service, bundle])
        .output()
        .map(|out| out.status.success())
        .unwrap_or(false)
}

/// What macOS holds back from a connection that is about to start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct Held {
    /// Nothing to see: the connection is refused.
    pub screen: bool,
    /// They would only watch, though the settings let them control.
    pub control: bool,
}

/// `None` when macOS holds back nothing this connection needs.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn held_back(screen: bool, control: bool, wants_control: bool) -> Option<Held> {
    let held = Held { screen: !screen, control: wants_control && !control };
    (held.screen || held.control).then_some(held)
}

/// The same, asked of macOS now. `None` on other systems.
pub fn held_now(wants_control: bool) -> Option<Held> {
    #[cfg(target_os = "macos")]
    return held_back(
        peerdesk_agent::macos::can_show_screen(),
        peerdesk_agent::macos::can_control(),
        wants_control,
    );
    #[cfg(not(target_os = "macos"))]
    {
        let _ = wants_control;
        None
    }
}

/// What macOS allows just changed: it counts from the next start.
#[tauri::command]
pub fn reopen_app(app: tauri::AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_press_clears_the_list_and_leaves_the_rest_to_macos() {
        let mut cleared = false;
        assert_eq!(step(true, || { cleared = true; true }), Step::Ask);
        assert!(cleared);
    }

    #[test]
    fn later_presses_open_the_page_and_clear_nothing() {
        assert_eq!(step(false, || panic!("cleared again")), Step::OpenPage);
    }

    #[test]
    fn a_list_that_cannot_be_cleared_gets_the_page_as_well() {
        assert_eq!(step(true, || false), Step::AskAndOpenPage);
    }

    #[test]
    fn a_connection_without_the_screen_is_held_back() {
        assert_eq!(held_back(false, true, true), Some(Held { screen: true, control: false }));
        assert_eq!(held_back(false, false, false), Some(Held { screen: true, control: false }));
    }

    #[test]
    fn control_counts_only_where_the_settings_give_it() {
        assert_eq!(held_back(true, false, true), Some(Held { screen: false, control: true }));
        assert_eq!(held_back(true, false, false), None);
        assert_eq!(held_back(true, true, true), None);
    }
}
