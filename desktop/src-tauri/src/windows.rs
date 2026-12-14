//! The app's windows and its tray menu.
//!
//! - `main`: this machine and the list of machines. It lives for as long as
//!   the app does, hidden or not: it holds the account.
//! - `session-<id>`: one machine being viewed, one window each.
//! - `hostbar`: see `host.rs`.

#[cfg(desktop)]
pub use imp::*;

#[derive(serde::Deserialize)]
#[cfg_attr(not(desktop), allow(dead_code))]
pub struct TrayItem {
    /// `show` and `quit` are carried out here, so they work whatever state the
    /// window is in. Anything else comes back as a `tray-action` event.
    id: String,
    /// Absent: a line between groups.
    label: Option<String>,
    #[serde(default)]
    disabled: bool,
    checked: Option<bool>,
    /// Shown beside it and working while the menu is open: on a Mac only,
    /// where such menus have them.
    shortcut: Option<String>,
}

/// The words of the menu a Mac has at the top of the screen.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub struct AppMenu {
    about: String,
    settings: String,
    services: String,
    hide: String,
    hide_others: String,
    show_all: String,
    quit: String,
    edit: String,
    undo: String,
    redo: String,
    cut: String,
    copy: String,
    paste: String,
    select_all: String,
    window: String,
    open: String,
    minimize: String,
    zoom: String,
    full_screen: String,
    close: String,
}

#[cfg(desktop)]
mod imp {
    use super::TrayItem;
    use peerdesk_agent::config::AppSettings;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem};
    #[cfg(not(target_os = "macos"))]
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
    use tauri::{AppHandle, Emitter, Manager, WebviewUrl, Window, WindowEvent, Wry};

    const SESSION: &str = "session-";
    /// The id Tauri gives the icon declared in tauri.conf.json.
    const TRAY: &str = "main";

    /// The main window was closed for good while machines were still being
    /// viewed: the app goes when the last of them does.
    #[derive(Default)]
    pub struct LeaveAfterSessions(AtomicBool);

    /// Closed in full screen on a Mac, the main window has to come out of it
    /// first: hidden at once it would leave a black screen behind.
    #[cfg(target_os = "macos")]
    static HIDE_WHEN_SMALL: AtomicBool = AtomicBool::new(false);

    fn hide_main(window: &Window) {
        #[cfg(target_os = "macos")]
        if window.is_fullscreen().unwrap_or(false) && window.set_fullscreen(false).is_ok() {
            HIDE_WHEN_SMALL.store(true, Ordering::SeqCst);
            return;
        }
        let _ = window.hide();
    }

    pub fn show_main(app: &AppHandle) {
        app.state::<LeaveAfterSessions>().0.store(false, Ordering::SeqCst);
        #[cfg(target_os = "macos")]
        HIDE_WHEN_SMALL.store(false, Ordering::SeqCst);
        // Hidden as a whole, with Command+H, its windows stay hidden.
        #[cfg(target_os = "macos")]
        let _ = app.show();
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }

    /// Whether closing the main window should only hide it. Read on every close
    /// so the Settings toggle applies at once; an unreadable settings file falls
    /// back to the default (hide), the same reading the rest of the app uses.
    fn hide_on_close() -> bool {
        hide_on_close_at(&AppSettings::settings_path(false))
    }

    fn hide_on_close_at(path: &std::path::Path) -> bool {
        AppSettings::load(path).unwrap_or_default().minimize_to_tray
    }

    /// A click on the app's icon in the Dock: with nothing of it on screen
    /// the main window comes back. The bar about a visitor is not a way in.
    #[cfg(target_os = "macos")]
    pub fn reopened(app: &AppHandle) {
        let shown = |w: &tauri::WebviewWindow| {
            w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
        };
        if !app.webview_windows().iter().any(|(label, w)| label != crate::host::BAR && label != crate::host::POINTER && shown(w)) {
            show_main(app);
        }
    }

    fn viewing(app: &AppHandle) -> bool {
        app.webview_windows().keys().any(|label| label.starts_with(SESSION))
    }

    pub fn on_event(window: &Window, event: &WindowEvent) {
        let app = window.app_handle();
        let label = window.label();
        match event {
            WindowEvent::CloseRequested { api, .. } if label == "main" => {
                let stay = hide_on_close();
                if stay || viewing(app) {
                    api.prevent_close();
                    hide_main(window);
                    app.state::<LeaveAfterSessions>().0.store(!stay, Ordering::SeqCst);
                } else {
                    // The bar about a visitor must not keep the app alive.
                    app.exit(0);
                }
            }
            // It says someone is here: it goes when they do.
            WindowEvent::CloseRequested { api, .. } if label == crate::host::BAR || label == crate::host::POINTER => api.prevent_close(),
            #[cfg(target_os = "macos")]
            WindowEvent::Resized(_) if label == "main" => {
                if HIDE_WHEN_SMALL.load(Ordering::SeqCst) && !window.is_fullscreen().unwrap_or(false) {
                    HIDE_WHEN_SMALL.store(false, Ordering::SeqCst);
                    let _ = window.hide();
                }
            }
            WindowEvent::Destroyed => {
                let Some(id) = label.strip_prefix(SESSION) else { return };
                let _ = app.emit_to("main", "session-closed", id);
                let last = !app.webview_windows().keys().any(|l| l.starts_with(SESSION) && l != label);
                if last && app.state::<LeaveAfterSessions>().0.load(Ordering::SeqCst) {
                    app.exit(0);
                }
            }
            _ => {}
        }
    }

    /// Opens the window for one machine, or brings the open one forward.
    /// Async: on Windows a window cannot be made from a blocking command.
    #[tauri::command]
    pub async fn open_session_window(
        app: AppHandle,
        peer_id: String,
        title: String,
    ) -> Result<(), String> {
        // A window label takes only some characters, and the list of machines
        // comes from a server.
        if peer_id.is_empty() || !peer_id.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err(format!("not a machine ID: {peer_id}"));
        }
        let label = format!("{SESSION}{peer_id}");
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.unminimize();
            let _ = w.show();
            return w.set_focus().map_err(|e| e.to_string());
        }
        let window = tauri::WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
            .title(format!("{title} - {}", app.package_info().name))
            .inner_size(1200.0, 780.0)
            .min_inner_size(800.0, 500.0)
            .center();
        // On a Mac the system's own buttons, over the session bar; the same
        // place as in the main window (tauri.macos.conf.json).
        #[cfg(target_os = "macos")]
        let window = window
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(18.0, 24.0))
            // Out of sight its session still runs.
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
        #[cfg(not(target_os = "macos"))]
        let window = window.decorations(false);
        window
            .build()
            .map(drop)
            .map_err(|e| e.to_string())
    }

    /// For the session windows, which have no account of their own.
    #[tauri::command]
    pub async fn focus_main_window(app: AppHandle) {
        show_main(&app);
    }

    /// Replaces the tray menu. The main window owns its content and language;
    /// until it calls this the menu is the English one built at start.
    /// `{name}` in a label is the compiled product name, so a branded build
    /// names itself.
    #[tauri::command]
    pub fn set_tray_menu(
        app: AppHandle,
        items: Vec<TrayItem>,
        tooltip: String,
    ) -> Result<(), String> {
        let Some(tray) = app.tray_by_id(TRAY) else { return Ok(()) };
        let menu = build(&app, &items).map_err(|e| e.to_string())?;
        tray.set_menu(Some(menu)).map_err(|e| e.to_string())?;
        let name = &app.package_info().name;
        tray.set_tooltip(Some(tooltip.replace("{name}", name))).map_err(|e| e.to_string())
    }

    /// `&` marks a keyboard letter in a menu; in a machine's name it is itself.
    fn label(text: &str, name: &str) -> String {
        text.replace("{name}", name).replace('&', "&&")
    }

    fn build(app: &AppHandle, items: &[TrayItem]) -> tauri::Result<Menu<Wry>> {
        let name = &app.package_info().name;
        let menu = Menu::new(app)?;
        for i in items {
            let keys = i.shortcut.as_deref().filter(|_| cfg!(target_os = "macos"));
            let item: Box<dyn IsMenuItem<Wry>> = match (&i.label, i.checked) {
                (None, _) => Box::new(PredefinedMenuItem::separator(app)?),
                (Some(text), Some(on)) => Box::new(CheckMenuItem::with_id(
                    app, &i.id, label(text, name), !i.disabled, on, keys,
                )?),
                (Some(text), None) => Box::new(MenuItem::with_id(
                    app, &i.id, label(text, name), !i.disabled, keys,
                )?),
            };
            menu.append(&*item)?;
        }
        Ok(menu)
    }

    /// Replaces the menu at the top of a Mac's screen; other systems have none.
    /// Until the main window calls this it is Tauri's, in English. What is
    /// picked here is carried out with the tray's: it goes by the same ids.
    #[tauri::command]
    pub fn set_app_menu(app: AppHandle, words: super::AppMenu) -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            let menu = app_menu(&app, &words).map_err(|e| e.to_string())?;
            app.set_menu(menu).map_err(|e| e.to_string())?;
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, words);
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn app_menu(app: &AppHandle, w: &super::AppMenu) -> tauri::Result<Menu<Wry>> {
        use tauri::menu::{PredefinedMenuItem as Own, Submenu, WINDOW_SUBMENU_ID};
        let name = &app.package_info().name;
        let line = || Own::separator(app);
        let ours = |id: &str, text: &str, keys: &str| {
            MenuItem::with_id(app, id, label(text, name), true, Some(keys))
        };
        let app_part = Submenu::with_items(app, name, true, &[
            &Own::about(app, Some(&label(&w.about, name)), None)?,
            &line()?,
            &ours("settings", &w.settings, "Cmd+,")?,
            &line()?,
            &Own::services(app, Some(&w.services))?,
            &line()?,
            &Own::hide(app, Some(&label(&w.hide, name)))?,
            &Own::hide_others(app, Some(&w.hide_others))?,
            &Own::show_all(app, Some(&w.show_all))?,
            &line()?,
            &ours("quit", &w.quit, "Cmd+Q")?,
        ])?;
        // Without these the shortcuts do nothing in this app's own fields.
        let edit = Submenu::with_items(app, &w.edit, true, &[
            &Own::undo(app, Some(&w.undo))?,
            &Own::redo(app, Some(&w.redo))?,
            &line()?,
            &Own::cut(app, Some(&w.cut))?,
            &Own::copy(app, Some(&w.copy))?,
            &Own::paste(app, Some(&w.paste))?,
            &Own::select_all(app, Some(&w.select_all))?,
        ])?;
        // Under this id macOS lists the open windows in it by itself.
        let window = Submenu::with_id_and_items(app, WINDOW_SUBMENU_ID, &w.window, true, &[
            &ours("show", &w.open, "Cmd+O")?,
            &line()?,
            &Own::minimize(app, Some(&w.minimize))?,
            &Own::maximize(app, Some(&w.zoom))?,
            &Own::fullscreen(app, Some(&w.full_screen))?,
            &line()?,
            &Own::close_window(app, Some(&w.close))?,
        ])?;
        Menu::with_items(app, &[&app_part, &edit, &window])
    }

    pub fn set_up_tray(app: &AppHandle) -> tauri::Result<()> {
        let Some(tray) = app.tray_by_id(TRAY) else {
            tracing::warn!("no tray icon to put a menu on");
            return Ok(());
        };
        let item = |id: &str, text: &str| TrayItem {
            id: id.into(),
            label: Some(text.into()),
            disabled: false,
            checked: None,
            shortcut: None,
        };
        tray.set_menu(Some(build(app, &[item("show", "Open {name}"), item("quit", "Quit")])?))?;
        // The left button opens the window; the menu is on the right one. On a
        // Mac a click on such an icon opens its menu, and nothing else.
        tray.set_show_menu_on_left_click(cfg!(target_os = "macos"))?;
        tray.on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "quit" => app.exit(0),
            id => {
                let _ = app.emit_to("main", "tray-action", id);
            }
        });
        #[cfg(not(target_os = "macos"))]
        tray.on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn a_machines_name_reads_in_the_menu_as_it_is() {
            assert_eq!(label("R&D server", "PeerDesk"), "R&&D server");
            assert_eq!(label("Open {name}", "B&B Support"), "Open B&&B Support");
        }

        fn scratch(name: &str) -> std::path::PathBuf {
            let dir = std::env::temp_dir()
                .join(format!("pd-hide-on-close-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            dir.join("settings.json")
        }

        #[test]
        fn close_hides_by_default_when_no_settings_were_saved() {
            assert!(hide_on_close_at(&scratch("missing")));
        }

        #[test]
        fn close_quits_when_the_host_turned_the_toggle_off() {
            let path = scratch("off");
            let s = AppSettings { minimize_to_tray: false, ..Default::default() };
            s.save(&path).unwrap();
            assert!(!hide_on_close_at(&path));
        }
    }
}

// Phones have one window and no tray.
#[cfg(not(desktop))]
mod stubs {
    #[tauri::command]
    pub async fn open_session_window(_peer_id: String, _title: String) -> Result<(), String> {
        Err("one window only".into())
    }
    #[tauri::command]
    pub async fn focus_main_window() {}
    #[tauri::command]
    pub fn set_app_menu(_words: super::AppMenu) {}
    #[tauri::command]
    pub fn set_tray_menu(_items: Vec<super::TrayItem>, _tooltip: String) -> Result<(), String> {
        Ok(())
    }
}
#[cfg(not(desktop))]
pub use stubs::*;
