//! What macOS has to allow before others can see and use this Mac. The app can
//! ask once for each; after that only the person can change it, in System
//! Settings, so the window opens the right page there.

#[derive(serde::Serialize)]
pub struct MacPermissions {
    /// "Screen Recording".
    screen: bool,
    /// "Accessibility".
    control: bool,
    /// Allowed now, but it counts once the app is opened again.
    reopen: bool,
}

#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub enum MacPermission {
    Screen,
    Control,
}

/// `None` on other systems: they ask for nothing of the kind.
#[tauri::command]
pub fn mac_permissions() -> Option<MacPermissions> {
    #[cfg(target_os = "macos")]
    return Some(MacPermissions {
        screen: peerdesk_agent::macos::can_show_screen(),
        control: peerdesk_agent::macos::can_control(),
        reopen: peerdesk_agent::macos::control_needs_reopening(),
    });
    #[cfg(not(target_os = "macos"))]
    None
}

/// Puts this app on the list the page shows, and opens the page.
#[tauri::command]
pub fn mac_allow(what: MacPermission) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use peerdesk_agent::macos;
        let page = match what {
            MacPermission::Screen => {
                macos::ask_to_show_screen();
                "Privacy_ScreenCapture"
            }
            MacPermission::Control => {
                macos::ask_to_control();
                "Privacy_Accessibility"
            }
        };
        std::process::Command::new("/usr/bin/open")
            .arg(format!("x-apple.systempreferences:com.apple.preference.security?{page}"))
            .spawn()
            .map(drop)
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = what;
        Err("only on a Mac".into())
    }
}

/// What macOS just allowed counts from the next start.
#[tauri::command]
pub fn reopen_app(app: tauri::AppHandle) {
    app.restart();
}
