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
    use peerdesk_agent::winservice::host_events::HostEvent;
    use std::sync::{Arc, Mutex};
    use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl};

    /// The live session of this app's own host. Outlives each run of the host.
    #[derive(Default)]
    pub struct Sessions(pub Arc<SessionGate>);

    pub const BAR: &str = "hostbar";
    const BAR_SIZE: LogicalSize<f64> = LogicalSize::new(600.0, 56.0);
    /// Between the bar and the edge of the usable screen.
    const BAR_GAP: f64 = 16.0;

    /// Where the person last dragged the bar, for the next visitor.
    #[derive(Default)]
    pub struct BarPlace(Mutex<Option<PhysicalPosition<i32>>>);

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
                if let Ok(at) = bar.outer_position() {
                    *app.state::<BarPlace>().0.lock().unwrap_or_else(|e| e.into_inner()) = Some(at);
                }
                let _ = bar.destroy();
            }
            _ => {}
        }
    }

    fn open_bar(app: &AppHandle) -> tauri::Result<()> {
        let bar = tauri::WebviewWindowBuilder::new(app, BAR, WebviewUrl::App("index.html".into()))
            .title(&app.package_info().name)
            .inner_size(BAR_SIZE.width, BAR_SIZE.height)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .decorations(false)
            // Windows 10 draws the shadow of such a window as a white frame.
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            // It must not take the keyboard from what they are doing.
            .focused(false)
            .visible(false)
            .build()?;
        let kept = *app.state::<BarPlace>().0.lock().unwrap_or_else(|e| e.into_inner());
        // The screen it was dragged to may be gone.
        let kept = kept.filter(|at| {
            let screens = app.available_monitors().unwrap_or_default();
            screens.iter().any(|m| fits(*at, m.scale_factor(), (m.position().x, m.position().y), (m.size().width, m.size().height)))
        });
        if let Some(at) = kept.or_else(|| bottom_center(app)) {
            bar.set_position(at)?;
        }
        bar.show()
    }

    /// Above the taskbar, where it covers the least of most programs.
    fn bottom_center(app: &AppHandle) -> Option<PhysicalPosition<i32>> {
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
        let y = f64::from(size.1) - (BAR_SIZE.height + BAR_GAP) * scale;
        PhysicalPosition::new(at.0 + x.max(0.0) as i32, at.1 + y.max(0.0) as i32)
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
        fn the_bar_sits_above_the_taskbar_in_the_middle() {
            assert_eq!(place((0, 0), (1920, 1040), 1.0), PhysicalPosition::new(660, 968));
            assert_eq!(place((0, 0), (1920, 1000), 1.5), PhysicalPosition::new(510, 892));
            // A screen to the left of the main one, and one too small for it.
            assert_eq!(place((-1280, 0), (1280, 720), 1.0).x, -940);
            assert_eq!(place((0, 0), (500, 40), 1.0), PhysicalPosition::new(0, 0));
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
    pub async fn connection_history() -> Result<Vec<()>, String> {
        Ok(Vec::new())
    }
}
#[cfg(not(desktop))]
pub use stubs::*;
