//! What the person at this machine sees about whoever is connected to it, and
//! what they decide: the visitor, the small bar on top of their work, the list
//! of past connections.
//!
//! The same for both hosts. This app's own is asked directly; the Windows
//! service publishes its visitor in `status.json` and listens for named events
//! (`peerdesk_agent::winservice::host_events`).

#[cfg(desktop)]
pub use imp::*;

#[cfg(desktop)]
mod imp {
    use peerdesk_agent::config::{AppSettings, Config};
    use peerdesk_agent::history::{self, Entry};
    use peerdesk_agent::session_gate::{SessionGate, Visitor};
    use peerdesk_agent::session_rules::{self, SessionRules};
    use peerdesk_agent::winservice::host_events::HostEvent;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use tauri::WindowSizeConstraints;
    use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow};

    /// The live session of this app's own host. Outlives each run of the host.
    #[derive(Default)]
    pub struct Sessions(pub Arc<SessionGate>);

    /// What happens by itself about sessions here. Watched for as long as the
    /// app runs, not just one run of its host: a new password or another
    /// server starts that again, and ends the session with it.
    pub struct Rules(pub tokio::sync::watch::Sender<SessionRules>);

    pub fn follow_rules(app: &AppHandle, settings: &AppSettings, cut_off: bool) {
        let (tx, rx) = tokio::sync::watch::channel(SessionRules::from(settings));
        app.manage(Rules(tx));
        let gate = Arc::clone(&app.state::<Sessions>().0);
        tauri::async_runtime::spawn(session_rules::run(gate, rx, cut_off, session_rules::lock_screen));
    }

    /// Leaving the app under a session ends it, with nobody left to lock.
    pub fn lock_before_leaving(app: &AppHandle) {
        let wanted = app.try_state::<Rules>().is_some_and(|r| r.0.borrow().lock);
        // An update comes back, and so may they.
        if wanted && app.state::<Sessions>().0.is_active() && !update_note().exists() {
            session_rules::lock_screen_now();
        }
    }

    /// What the version that installed an update leaves for the next one.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Updated {
        /// Someone was connected.
        pub cut_off: bool,
    }

    /// An installer that was refused leaves the note behind; by then whoever
    /// was connected is long gone.
    const UPDATE_TAKES: Duration = Duration::from_secs(600);

    fn update_note() -> PathBuf {
        crate::update_state::state_path().with_file_name("peerdesk-updating")
    }

    pub fn before_update(app: &AppHandle) {
        let here = app.state::<Sessions>().0.is_active();
        if let Err(e) = std::fs::write(update_note(), if here { "visited" } else { "" }) {
            tracing::warn!("could not leave a note for the new version: {e}");
        }
    }

    pub fn update_failed() {
        let _ = std::fs::remove_file(update_note());
    }

    pub fn after_update() -> Option<Updated> {
        take_note(&update_note())
    }

    fn take_note(path: &Path) -> Option<Updated> {
        let said = std::fs::read_to_string(path).ok()?;
        let age = std::fs::metadata(path).and_then(|m| m.modified()).ok().and_then(|at| at.elapsed().ok());
        let _ = std::fs::remove_file(path);
        age.is_some_and(|a| a < UPDATE_TAKES).then_some(Updated { cut_off: said == "visited" })
    }

    pub const BAR: &str = "hostbar";
    const BAR_SIZE: LogicalSize<f64> = LogicalSize::new(600.0, 56.0);
    /// Folded away: still there to be seen, and to be opened again.
    const STRIP_SIZE: LogicalSize<f64> = LogicalSize::new(140.0, 12.0);
    /// Between the bar and the edge of the usable screen.
    const BAR_GAP: f64 = 8.0;

    /// Where the person last dragged the bar, for the next visitor, who is
    /// always announced in full.
    #[derive(Default)]
    pub struct BarPlace(Mutex<Place>);

    #[derive(Default, Clone, Copy)]
    struct Place {
        /// Of the whole bar, not of the strip.
        at: Option<PhysicalPosition<i32>>,
        folded: bool,
    }

    impl BarPlace {
        fn lock(&self) -> std::sync::MutexGuard<'_, Place> {
            self.0.lock().unwrap_or_else(|e| e.into_inner())
        }
    }

    /// The service's visitor. Windows only; a service that is not running has
    /// none, whatever the file it left behind says.
    fn service_visitor() -> Option<Visitor> {
        #[cfg(windows)]
        {
            use peerdesk_agent::service::{service_state, ServiceState};
            let dir = peerdesk_agent::machine::default_dir();
            let visitor = peerdesk_agent::machine::read_status(&dir)?.visitor?;
            (service_state() == ServiceState::Running).then_some(visitor)
        }
        #[cfg(not(windows))]
        None
    }

    fn visitor_now(gate: &SessionGate) -> Option<Visitor> {
        let own = gate.visitor().borrow().clone();
        own.or_else(service_visitor)
    }

    #[tauri::command]
    pub async fn get_visitor(sessions: State<'_, Sessions>) -> Result<Option<Visitor>, String> {
        Ok(visitor_now(&sessions.0))
    }

    async fn decide(gate: &SessionGate, what: HostEvent) -> Result<(), String> {
        if gate.is_active() {
            what.apply(gate);
            return Ok(());
        }
        #[cfg(windows)]
        {
            // What the service does shows in its status: believe that, not
            // that the event could be set.
            let Some(before) = service_visitor() else { return Err("nobody is connected".into()) };
            peerdesk_agent::winservice::host_events::signal(what).map_err(|e| format!("{e:#}"))?;
            for _ in 0..ANSWER_TRIES {
                if carried_out(what, &before, service_visitor().as_ref()) {
                    return Ok(());
                }
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
            Err("the PeerDesk service did not answer".into())
        }
        #[cfg(not(windows))]
        Err("nobody is connected".into())
    }

    /// Longer than the goodbye to a viewer whose network is gone.
    #[cfg(windows)]
    const ANSWER_TRIES: usize = 40;

    #[cfg_attr(not(windows), allow(dead_code))]
    fn carried_out(what: HostEvent, before: &Visitor, now: Option<&Visitor>) -> bool {
        let same = now.filter(|v| v.since == before.since);
        match what {
            HostEvent::EndSession => same.is_none(),
            HostEvent::TakeControl => now.map_or(true, |v| v.paused),
            HostEvent::GiveControl => now.map_or(true, |v| !v.paused),
        }
    }

    #[tauri::command]
    pub async fn end_visitor_session(sessions: State<'_, Sessions>) -> Result<(), String> {
        decide(&sessions.0, HostEvent::EndSession).await
    }

    #[tauri::command]
    pub async fn set_visitor_paused(
        sessions: State<'_, Sessions>,
        paused: bool,
    ) -> Result<(), String> {
        decide(&sessions.0, if paused { HostEvent::TakeControl } else { HostEvent::GiveControl }).await
    }

    /// Newest first. Both hosts' lists: installing the service must not hide
    /// who connected before it.
    #[tauri::command]
    pub async fn connection_history() -> Result<Vec<Entry>, String> {
        let mut all = Config::config_path(false)
            .parent()
            .map(|dir| history::read(&dir.join(history::FILE)))
            .unwrap_or_default();
        #[cfg(windows)]
        all.extend(history::read(&peerdesk_agent::machine::default_dir().join(history::FILE)));
        all.sort_by_key(|e| std::cmp::Reverse(e.at));
        Ok(all)
    }

    /// Follows the visitor for as long as the app runs: tells the windows, and
    /// opens and closes the bar.
    pub fn watch(app: AppHandle) {
        tauri::async_runtime::spawn(async move {
            let gate = Arc::clone(&app.state::<Sessions>().0);
            let mut own = gate.visitor();
            let mut shown: Option<Visitor> = None;
            loop {
                let now = visitor_now(&gate);
                if now != shown {
                    let _ = app.emit("visitor", &now);
                    shown = now;
                }
                sync_bar(&app, shown.is_some());
                // The service's file is watched by asking; so is the setting
                // that hides the bar.
                let _ = tokio::time::timeout(std::time::Duration::from_secs(1), own.changed()).await;
            }
        });
    }

    pub const POINTER: &str = "visitorpointer";
    /// The arrow, and room for a name.
    const POINTER_SIZE: LogicalSize<f64> = LogicalSize::new(220.0, 42.0);
    /// A screen shows no more than this.
    const FRAME: Duration = Duration::from_millis(16);

    /// Draws where a visitor with a pointer of their own points, for as long
    /// as the app runs.
    pub fn follow_pointer(app: AppHandle) {
        tauri::async_runtime::spawn(async move {
            let gate = Arc::clone(&app.state::<Sessions>().0);
            let (mut spot, mut visitor) = (gate.pointer(), gate.visitor());
            let (loaded, mut ready) = tokio::sync::watch::channel(false);
            let mut shown = false;
            loop {
                let at = *spot.borrow_and_update();
                let someone = visitor.borrow_and_update().is_some();
                let window = app.get_webview_window(POINTER);
                match (window, at) {
                    (None, Some(_)) if someone => {
                        loaded.send_replace(false);
                        if let Err(e) = make_pointer(&app, loaded.clone()) {
                            tracing::warn!("could not draw the visitor's pointer: {e}");
                            // Not again for this visitor's every move.
                            let _ = visitor.changed().await;
                        }
                    }
                    (Some(w), _) if !someone => {
                        shown = false;
                        let _ = w.destroy();
                    }
                    (Some(w), None) if shown => {
                        shown = false;
                        let _ = w.hide();
                    }
                    // Before its page is there the window is not see-through.
                    (Some(w), Some(at)) if *ready.borrow_and_update() => {
                        let _ = w.set_position(beside(at));
                        if !shown {
                            // In this order: Linux crashes over a window it
                            // has not shown yet.
                            shown = w.show().and_then(|()| w.set_ignore_cursor_events(true)).is_ok();
                        }
                    }
                    _ => {}
                }
                tokio::time::sleep(FRAME).await;
                tokio::select! {
                    _ = spot.changed() => {}
                    _ = visitor.changed() => {}
                    _ = ready.changed() => {}
                }
            }
        });
    }

    fn make_pointer(app: &AppHandle, loaded: tokio::sync::watch::Sender<bool>) -> tauri::Result<()> {
        tauri::WebviewWindowBuilder::new(app, POINTER, WebviewUrl::App("index.html".into()))
            .title(&app.package_info().name)
            .inner_size(POINTER_SIZE.width, POINTER_SIZE.height)
            .inner_size_constraints(exactly(POINTER_SIZE))
            .resizable(cfg!(target_os = "linux"))
            .decorations(false)
            .shadow(false)
            .transparent(true)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .skip_taskbar(true)
            .focused(false)
            .focusable(false)
            // The visitor sees their pointer already, without the delay.
            .content_protected(true)
            .visible(false)
            .on_page_load(move |_, page| {
                if page.event() == tauri::webview::PageLoadEvent::Finished {
                    loaded.send_replace(true);
                }
            })
            .build()?;
        Ok(())
    }

    /// Right next to the place, not over it: a click made there must reach what
    /// is under it whatever the system thinks of see-through windows.
    fn beside(at: (i32, i32)) -> tauri::Position {
        let (x, y) = (at.0 + 1, at.1 + 1);
        // A Mac moves its pointer in points, the others in pixels.
        if cfg!(target_os = "macos") {
            tauri::LogicalPosition::new(f64::from(x), f64::from(y)).into()
        } else {
            PhysicalPosition::new(x, y).into()
        }
    }

    fn sync_bar(app: &AppHandle, someone: bool) {
        let open = app.get_webview_window(BAR);
        if !someone && open.is_none() {
            return;
        }
        let wanted = someone
            && AppSettings::load(&AppSettings::settings_path(false)).unwrap_or_default().show_host_bar;
        match open {
            None if wanted => {
                if let Err(e) = open_bar(app) {
                    tracing::warn!("could not show who is connected: {e}");
                }
            }
            Some(bar) if !wanted => {
                let place = app.state::<BarPlace>();
                let mut place = place.lock();
                if let Ok(at) = bar.outer_position() {
                    place.at = Some(if place.folded { moved(&bar, at, STRIP_SIZE, BAR_SIZE) } else { at });
                }
                place.folded = false;
                let _ = bar.destroy();
            }
            _ => {}
        }
    }

    fn open_bar(app: &AppHandle) -> tauri::Result<()> {
        let bar = tauri::WebviewWindowBuilder::new(app, BAR, WebviewUrl::App("index.html".into()))
            .title(&app.package_info().name)
            .inner_size(BAR_SIZE.width, BAR_SIZE.height)
            .inner_size_constraints(exactly(BAR_SIZE))
            // Linux changes the size of no window that has this off; held to
            // one size at a time, nobody can drag its edges there either.
            .resizable(cfg!(target_os = "linux"))
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            // Windows 10 draws the shadow of such a window as a white frame.
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            // It must not take the keyboard from what they are doing.
            .focused(false)
            // A Mac gives the first click on such a window to nobody: the
            // buttons would need two, and dragging would not start.
            .accept_first_mouse(true)
            .visible(false)
            .build()?;
        let kept = app.state::<BarPlace>().lock().at;
        // The screen it was dragged to may be gone.
        let kept = kept.filter(|at| {
            let screens = app.available_monitors().unwrap_or_default();
            screens.iter().any(|m| fits(*at, m.scale_factor(), (m.position().x, m.position().y), (m.size().width, m.size().height)))
        });
        if let Some(at) = kept.or_else(|| top_center(app)) {
            bar.set_position(at)?;
        }
        bar.show()
    }

    /// Folds the bar into a strip, or opens it again.
    #[tauri::command]
    pub async fn fold_host_bar(app: AppHandle, folded: bool) -> Result<(), String> {
        let Some(bar) = app.get_webview_window(BAR) else { return Ok(()) };
        let place = app.state::<BarPlace>();
        let mut place = place.lock();
        if place.folded == folded {
            return Ok(());
        }
        let (from, to) = if folded { (BAR_SIZE, STRIP_SIZE) } else { (STRIP_SIZE, BAR_SIZE) };
        let resize = || {
            let at = moved(&bar, bar.outer_position()?, from, to);
            bar.set_size_constraints(exactly(to))?;
            bar.set_size(to)?;
            bar.set_position(at)
        };
        resize().map_err(|e: tauri::Error| e.to_string())?;
        place.folded = folded;
        Ok(())
    }

    /// Systems have a smallest width for a window, wider than the strip, unless
    /// told otherwise.
    fn exactly(size: LogicalSize<f64>) -> WindowSizeConstraints {
        let (width, height) = (tauri::LogicalUnit::new(size.width), tauri::LogicalUnit::new(size.height));
        WindowSizeConstraints {
            min_width: Some(width.into()),
            min_height: Some(height.into()),
            max_width: Some(width.into()),
            max_height: Some(height.into()),
        }
    }

    fn moved(bar: &WebviewWindow, at: PhysicalPosition<i32>, from: LogicalSize<f64>, to: LogicalSize<f64>) -> PhysicalPosition<i32> {
        let Ok(Some(screen)) = bar.current_monitor() else { return at };
        let area = screen.work_area();
        resized(at, from, to, screen.scale_factor(), (area.position.x, area.position.y), (area.size.width, area.size.height))
    }

    /// Where the window goes when its size changes: the middle stays, and so
    /// does the edge nearer to the screen's, as far as all of it stays visible.
    fn resized(
        at: PhysicalPosition<i32>, from: LogicalSize<f64>, to: LogicalSize<f64>, scale: f64,
        screen: (i32, i32), size: (u32, u32),
    ) -> PhysicalPosition<i32> {
        let (left, top) = (f64::from(at.x - screen.0), f64::from(at.y - screen.1));
        let (wide, high) = (f64::from(size.0), f64::from(size.1));
        let x = left + (from.width - to.width) * scale / 2.0;
        let low = top + from.height * scale / 2.0 > high / 2.0;
        let y = if low { top + (from.height - to.height) * scale } else { top };
        let inside = |v: f64, most: f64| v.min(most).max(0.0).round() as i32;
        PhysicalPosition::new(
            screen.0 + inside(x, wide - to.width * scale),
            screen.1 + inside(y, high - to.height * scale),
        )
    }

    /// Under the menu bar a Mac has there, and on no taskbar or Dock.
    fn top_center(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
        let screen = app.primary_monitor().ok()??;
        let area = screen.work_area();
        let scale = screen.scale_factor();
        Some(place(
            (area.position.x, area.position.y),
            (area.size.width, area.size.height),
            scale,
        ))
    }

    fn place(at: (i32, i32), size: (u32, u32), scale: f64) -> PhysicalPosition<i32> {
        let x = (f64::from(size.0) - BAR_SIZE.width * scale) / 2.0;
        PhysicalPosition::new(at.0 + x.max(0.0) as i32, at.1 + (BAR_GAP * scale) as i32)
    }

    /// Its middle is on this screen: enough to read it and drag it.
    fn fits(at: PhysicalPosition<i32>, scale: f64, screen: (i32, i32), size: (u32, u32)) -> bool {
        let x = f64::from(at.x - screen.0) + BAR_SIZE.width * scale / 2.0;
        let y = f64::from(at.y - screen.1) + BAR_SIZE.height * scale / 2.0;
        (0.0..f64::from(size.0)).contains(&x) && (0.0..f64::from(size.1)).contains(&y)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn an_update_tells_the_new_version_whom_it_cut_off_once() {
            let dir = std::env::temp_dir().join("pd_update_note_test");
            let _ = std::fs::create_dir_all(&dir);
            let note = dir.join("note");
            let _ = std::fs::remove_file(&note);
            assert_eq!(take_note(&note), None);
            std::fs::write(&note, "").unwrap();
            assert_eq!(take_note(&note), Some(Updated { cut_off: false }));
            std::fs::write(&note, "visited").unwrap();
            assert_eq!(take_note(&note), Some(Updated { cut_off: true }));
            assert_eq!(take_note(&note), None, "read once");
            // An installer that was refused yesterday.
            let f = std::fs::File::create(&note).unwrap();
            f.set_modified(std::time::SystemTime::now() - 2 * UPDATE_TAKES).unwrap();
            assert_eq!(take_note(&note), None);
            assert!(!note.exists());
        }

        #[test]
        fn a_bar_left_on_a_screen_that_is_gone_is_not_put_there() {
            let left = PhysicalPosition::new(-900, 600);
            assert!(fits(left, 1.0, (-1280, 0), (1280, 720)));
            assert!(!fits(left, 1.0, (0, 0), (1920, 1080)));
        }

        #[test]
        fn a_decision_counts_once_the_service_shows_it() {
            let v = Visitor { remote_ip: "203.0.113.24".into(), name: None, since: 5, control: true, paused: false };
            let held = Visitor { paused: true, ..v.clone() };
            let next = Visitor { since: 9, ..v.clone() };
            assert!(!carried_out(HostEvent::EndSession, &v, Some(&v)));
            assert!(carried_out(HostEvent::EndSession, &v, None) && carried_out(HostEvent::EndSession, &v, Some(&next)));
            assert!(!carried_out(HostEvent::TakeControl, &v, Some(&v)) && carried_out(HostEvent::TakeControl, &v, Some(&held)));
            assert!(carried_out(HostEvent::GiveControl, &held, Some(&v)));
        }

        #[test]
        fn folding_keeps_the_bar_where_it_is() {
            let at = PhysicalPosition::new;
            let fold = |p, scale| resized(p, BAR_SIZE, STRIP_SIZE, scale, (0, 25), (1800, 1100));
            let open = |p, scale| resized(p, STRIP_SIZE, BAR_SIZE, scale, (0, 25), (1800, 1100));
            assert_eq!(fold(at(600, 33), 1.0), at(830, 33));
            assert_eq!(open(at(830, 33), 1.0), at(600, 33));
            assert_eq!(fold(at(300, 41), 2.0), at(760, 41));
            // Near the bottom its lower edge stays.
            assert_eq!(fold(at(600, 1061), 1.0), at(830, 1105));
            assert_eq!(open(at(830, 1105), 1.0), at(600, 1061));
            // A strip dragged into a corner opens on the screen.
            assert_eq!(open(at(1700, 25), 1.0), at(1200, 25));
            assert_eq!(open(at(0, 1113), 1.0), at(0, 1069));
        }

        #[test]
        fn the_bar_sits_at_the_top_in_the_middle() {
            assert_eq!(place((0, 0), (1920, 1040), 1.0), PhysicalPosition::new(660, 8));
            assert_eq!(place((0, 50), (1920, 1000), 1.5), PhysicalPosition::new(510, 62));
            // A screen to the left of the main one, and one too small for it.
            assert_eq!(place((-1280, 0), (1280, 720), 1.0).x, -940);
            assert_eq!(place((0, 0), (500, 40), 1.0), PhysicalPosition::new(0, 8));
        }

        #[tokio::test]
        async fn a_decision_goes_to_this_apps_own_session_first() {
            let gate = SessionGate::default();
            gate.connected(gate.begin(true));
            decide(&gate, HostEvent::TakeControl).await.unwrap();
            assert!(gate.is_paused());
        }
    }
}

// Phones only view: nobody connects to them.
#[cfg(not(desktop))]
mod stubs {
    #[tauri::command]
    pub async fn get_visitor() -> Result<Option<()>, String> {
        Ok(None)
    }
    #[tauri::command]
    pub async fn end_visitor_session() -> Result<(), String> {
        Ok(())
    }
    #[tauri::command]
    pub async fn set_visitor_paused(_paused: bool) -> Result<(), String> {
        Ok(())
    }
    #[tauri::command]
    pub async fn fold_host_bar(_folded: bool) -> Result<(), String> {
        Ok(())
    }
    #[tauri::command]
    pub async fn connection_history() -> Result<Vec<()>, String> {
        Ok(Vec::new())
    }
}
#[cfg(not(desktop))]
pub use stubs::*;
