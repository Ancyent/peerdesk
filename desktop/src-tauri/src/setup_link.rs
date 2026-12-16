//! `peerdesk://setup?…` links opened from a browser, the setup page of a
//! server above all. The link only waits here: the window asks the person
//! before anything changes (SetupLinkPrompt.tsx), and only then is it applied
//! with `apply_config_link`.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_deep_link::DeepLinkExt;

use crate::windows;

/// The link not yet shown to the person. A newer one replaces it.
#[derive(Default)]
pub struct Pending(Mutex<Option<String>>);

/// What the window listens for; it then takes the link with `take`.
const EVENT: &str = "setup-link";

/// Only setup links: the scheme may grow other uses.
fn is_setup(url: &str) -> bool {
    url.starts_with("peerdesk://setup?")
}

fn keep(app: &AppHandle, url: &str) {
    if !is_setup(url) {
        return;
    }
    *app.state::<Pending>().0.lock().unwrap() = Some(url.to_string());
    windows::show_main(app);
    let _ = app.emit_to("main", EVENT, ());
}

/// Links that start the app, and those opened while it runs. On Windows and
/// Linux a second launch carries the link; the single-instance plugin hands
/// it over to this copy.
pub fn watch(app: &AppHandle) {
    // An AppImage is not installed, so nothing told the desktop about the
    // scheme. The packages and the Windows and Mac installers do that.
    #[cfg(target_os = "linux")]
    if app.env().appimage.is_some() {
        if let Err(e) = app.deep_link().register_all() {
            tracing::warn!("peerdesk:// links not registered: {e}");
        }
    }
    if let Ok(Some(urls)) = app.deep_link().get_current() {
        if let Some(url) = urls.iter().map(|u| u.as_str()).rfind(|u| is_setup(u)) {
            keep(app, url);
        }
    }
    let handle = app.clone();
    app.deep_link().on_open_url(move |event| {
        if let Some(url) = event.urls().iter().map(|u| u.as_str()).rfind(|u| is_setup(u)) {
            keep(&handle, url);
        }
    });
}

/// The waiting link, once.
pub fn take(app: &AppHandle) -> Option<String> {
    app.state::<Pending>().0.lock().unwrap().take()
}

#[cfg(test)]
mod tests {
    use super::is_setup;

    #[test]
    fn only_setup_links_are_kept() {
        assert!(is_setup("peerdesk://setup?server=https%3A%2F%2Fdesk.example.com&api_token=AB12-CD34"));
        assert!(!is_setup("peerdesk://connect?id=123"));
        assert!(!is_setup("https://desk.example.com/join/AB12-CD34"));
    }
}
