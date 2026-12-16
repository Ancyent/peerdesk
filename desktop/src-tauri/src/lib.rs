#[cfg(desktop)]
mod autostart;
mod clipboard;
mod host;
mod permissions;
#[cfg(desktop)]
mod setup_link;
#[cfg(not(target_os = "android"))]
mod theme_cache;
mod update_state;
mod windows;

use std::collections::HashMap;
use std::sync::Arc;
#[cfg(desktop)]
use tauri::{Emitter, Manager};
use tauri::State;

use tokio::sync::Mutex;

#[cfg(not(target_os = "android"))]
use peerdesk_agent::{
    config::{generate_simple_password, AccessMode, AppSettings, Config},
    run_agent, AgentConfig, ApprovalRequest, Decision,
};

/// An incoming connection awaiting the host's decision, held server-side until
/// the UI polls for it and responds.
pub struct PendingApproval {
    pub remote_ip: String,
    /// The permission profile the session will run under if accepted:
    /// "attended" or "unattended" (see `profile_name`). A string rather than
    /// the agent's enum because this struct also builds on Android, which does
    /// not link the agent.
    pub profile: &'static str,
    /// The account's name, when they are signed in.
    pub name: Option<String>,
    /// What they will be able to do: `input`, `file_transfer`, `clipboard`...
    pub can: serde_json::Value,
    #[cfg(not(target_os = "android"))]
    pub reply: tokio::sync::oneshot::Sender<Decision>,
}

impl PendingApproval {
    /// What the prompt is drawn from.
    fn shown(&self, viewer_id: &str) -> serde_json::Value {
        serde_json::json!({
            "viewer_id": viewer_id,
            "remote_ip": self.remote_ip,
            "name": self.name,
            "profile": self.profile,
            "can": self.can,
        })
    }
}

/// The name the UI and the agent's `capabilities` message use for a profile.
#[cfg(not(target_os = "android"))]
fn profile_name(p: peerdesk_agent::permissions::PermissionProfile) -> &'static str {
    match p {
        peerdesk_agent::permissions::PermissionProfile::Attended => "attended",
        peerdesk_agent::permissions::PermissionProfile::Unattended => "unattended",
    }
}

/// What the host's own settings decide about an incoming request before
/// anyone is asked: incoming connections are off, or the approval prompt is.
/// `None` asks the person here.
/// Read per request, so a change in Settings applies to the next connection.
#[cfg(not(target_os = "android"))]
fn settled_by_settings(
    settings: &AppSettings,
    profile: peerdesk_agent::permissions::PermissionProfile,
) -> Option<Decision> {
    if settings.access_mode == AccessMode::NoIncoming {
        Some(Decision::AccessOff)
    } else if !settings.asks(profile) {
        Some(Decision::Automatic)
    } else {
        None
    }
}

/// Which kind of password the embedded host admits viewers with, given its
/// config and the generated password it displays at `visible_path`. Decides
/// the permission profile of every session in the coming run.
#[cfg(not(target_os = "android"))]
fn password_kind_of(
    cfg: &Config,
    visible_path: &std::path::Path,
) -> peerdesk_agent::permissions::PasswordKind {
    let shown = std::fs::read_to_string(visible_path).ok();
    peerdesk_agent::permissions::classify_password(shown.as_deref(), cfg)
}

/// The temporary password that works beside the person's own one, made now if
/// there is none yet. `None` when it is the only one.
#[cfg(not(target_os = "android"))]
fn temporary_beside(
    main: peerdesk_agent::permissions::PasswordKind,
) -> Option<peerdesk_agent::permissions::Credentials> {
    if main != peerdesk_agent::permissions::PasswordKind::Permanent {
        return None;
    }
    let shown = read_visible_password().unwrap_or_else(|| {
        let new = generate_simple_password();
        write_visible_password(&new);
        new
    });
    peerdesk_agent::permissions::Credentials::of(&shown)
        .inspect_err(|e| tracing::warn!("no temporary password this time: {e}"))
        .ok()
}

#[derive(Default)]
pub struct AgentState {
    pub running: bool,
    pub peer_id: String,
    pub security_code: Option<String>,
    /// Handle to abort the spawned run_agent task on stop.
    pub task: Option<tokio::task::AbortHandle>,
    /// Incoming connections awaiting a host accept/reject, keyed by viewer_id.
    pub pending_approvals: HashMap<String, PendingApproval>,
    /// Order in which approvals arrived (FIFO for the UI to show).
    pub pending_order: Vec<String>,
    /// Kept so `save_settings` can push new permissions to the running agent.
    /// `None` while no agent is running.
    #[cfg(not(target_os = "android"))]
    pub permissions_tx: Option<tokio::sync::watch::Sender<peerdesk_agent::permissions::Profiles>>,
    /// What the server said about this machine in the latest run of the
    /// embedded agent. Kept after that run ends: a rejected agent stops, and
    /// the window has to say why.
    #[cfg(not(target_os = "android"))]
    pub registration: Option<tokio::sync::watch::Receiver<peerdesk_agent::Registration>>,
    /// Whether the server lets a temporary password work beside the person's
    /// own one; an older server takes only one.
    #[cfg(not(target_os = "android"))]
    pub temporary_works: Option<tokio::sync::watch::Receiver<bool>>,
}

/// The `approval_status` the window shows.
#[cfg(not(target_os = "android"))]
fn approval_status(has_api_key: bool, registration: peerdesk_agent::Registration) -> String {
    use peerdesk_agent::Registration;
    match registration {
        // With no key there is no account, so nobody to approve anything.
        _ if !has_api_key => "standalone",
        Registration::Pending => "pending",
        Registration::Denied => "denied",
        // Unknown: the server has not answered; the window checks it separately.
        Registration::Approved | Registration::Unknown => "approved",
    }
    .to_string()
}

/// Plaintext access password, stored 0600 next to config.json so the host can
/// display its own password. (config.json only keeps the bcrypt hash.)
#[cfg(not(target_os = "android"))]
fn password_file_path() -> std::path::PathBuf {
    Config::config_path(false)
        .parent()
        .unwrap_or(std::path::Path::new("."))
        .join("password.txt")
}

#[cfg(not(target_os = "android"))]
fn read_visible_password() -> Option<String> {
    std::fs::read_to_string(password_file_path())
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Whether the person chose their own password, given the generated one that
/// is kept to be shown. Asked every few seconds, so without bcrypt when the
/// config has what it takes.
#[cfg(not(target_os = "android"))]
fn has_own_password(cfg: &Config, shown: Option<&str>) -> bool {
    match (shown, &cfg.hmac_key) {
        _ if cfg.password_hash.is_empty() => false,
        (None, _) => true,
        (Some(shown), Some(key)) => peerdesk_agent::config::derive_hmac_key(shown) != *key,
        (Some(_), None) => {
            peerdesk_agent::permissions::classify_password(shown, cfg)
                == peerdesk_agent::permissions::PasswordKind::Permanent
        }
    }
}

/// Set a password the host chose (the "permanent" password) on the embedded
/// host's config at `config_path`, creating the config if the host never ran.
/// It is never displayed. The generated one (`visible_path`) stays, to work
/// beside it (`AgentConfig::temporary`). Errors are stable codes
/// (`password_too_short`, ...) the UI translates.
#[cfg(not(target_os = "android"))]
fn apply_chosen_password(
    config_path: &std::path::Path,
    visible_path: &std::path::Path,
    password: &str,
) -> Result<(), String> {
    peerdesk_agent::password::validate(password).map_err(|e| e.code().to_string())?;
    if config_path.exists() {
        // Locked read-modify-write: the embedded agent may be saving its
        // update policy to the same file right now.
        Config::set_password(config_path, password).map_err(|e| e.to_string())?;
    } else {
        Config::load_or_create(
            config_path,
            password,
            std::env::var("PEERDESK_SERVER").ok().as_deref(),
            std::env::var("API_KEY").ok().filter(|t| !t.is_empty()).as_deref(),
        )
        .map_err(|e| e.to_string())?;
    }
    // Choosing the one on the screen would leave the chosen one displayed: the
    // next start makes another.
    let shown = std::fs::read_to_string(visible_path).unwrap_or_default();
    if shown.trim() == password {
        if let Err(e) = std::fs::write(visible_path, "") {
            tracing::warn!("could not empty {}: {e}", visible_path.display());
        }
    }
    Ok(())
}

#[cfg(not(target_os = "android"))]
fn write_visible_password(pw: &str) {
    let path = password_file_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&path)
        {
            let _ = f.write_all(pw.as_bytes());
        }
    }
    #[cfg(not(unix))]
    {
        let _ = std::fs::write(&path, pw);
    }
}

type SharedAgentState = Arc<Mutex<AgentState>>;

// ── activity log ──────────────────────────────────────────────────────────────
// Capture the agent's tracing output into an in-memory ring buffer so the UI
// can show what's happening (connecting, registered, errors, reconnects).

static LOG_BUFFER: std::sync::Mutex<std::collections::VecDeque<String>> =
    std::sync::Mutex::new(std::collections::VecDeque::new());

struct LogWriter;
impl std::io::Write for LogWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if let Ok(s) = std::str::from_utf8(buf) {
            if let Ok(mut q) = LOG_BUFFER.lock() {
                for line in s.lines() {
                    let line = line.trim();
                    if !line.is_empty() {
                        q.push_back(line.to_string());
                        while q.len() > 300 {
                            q.pop_front();
                        }
                    }
                }
            }
        }
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

struct MakeLogWriter;
impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for MakeLogWriter {
    type Writer = LogWriter;
    fn make_writer(&'a self) -> Self::Writer {
        LogWriter
    }
}

/// Keeps the file writer's background thread alive for the whole run.
#[cfg(not(target_os = "android"))]
static LOG_FILE_GUARD: std::sync::OnceLock<tracing_appender::non_blocking::WorkerGuard> =
    std::sync::OnceLock::new();

/// Where the app writes its log files: the folder Tauri's app_log_dir uses on
/// Windows and Linux (%LOCALAPPDATA%\io.peerdesk.desktop\logs,
/// ~/.local/share/io.peerdesk.desktop/logs).
#[cfg(not(target_os = "android"))]
fn log_dir() -> Option<std::path::PathBuf> {
    dirs::data_local_dir().map(|d| d.join("io.peerdesk.desktop").join("logs"))
}

/// Logs go to the in-app buffer (shown in the UI) and, off Android, to a daily
/// file `desktop.log.YYYY-MM-DD` (14 kept), so the embedded host's log survives
/// a restart and can be sent with a bug report.
fn init_logging() {
    use tracing_subscriber::{filter::LevelFilter, fmt, prelude::*};
    let memory = fmt::layer()
        .with_writer(MakeLogWriter)
        .with_ansi(false)
        .with_target(false);
    #[cfg(not(target_os = "android"))]
    let file = log_dir().and_then(|dir| {
        std::fs::create_dir_all(&dir).ok()?;
        let appender = tracing_appender::rolling::RollingFileAppender::builder()
            .rotation(tracing_appender::rolling::Rotation::DAILY)
            .filename_prefix("desktop.log")
            .max_log_files(14)
            .build(&dir)
            .ok()?;
        let (writer, guard) = tracing_appender::non_blocking(appender);
        let _ = LOG_FILE_GUARD.set(guard);
        Some(fmt::layer().with_writer(writer).with_ansi(false))
    });
    let registry = tracing_subscriber::registry()
        .with(LevelFilter::INFO)
        .with(memory);
    #[cfg(not(target_os = "android"))]
    let _ = registry.with(file).try_init();
    #[cfg(target_os = "android")]
    let _ = registry.try_init();
    #[cfg(not(target_os = "android"))]
    if let Some(dir) = log_dir() {
        tracing::info!("PeerDesk desktop logging to {}", dir.display());
    }
}

/// ICE servers (STUN + TURN relay) for the desktop viewer, fetched from the
/// server using the agent's API key. Without the TURN relay, a viewer on a
/// different network than the host connects but sees a black screen.
#[derive(serde::Serialize)]
struct IceServer {
    urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    credential: Option<String>,
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn get_turn_credentials() -> Result<Vec<IceServer>, String> {
    let cfg = Config::load(&Config::config_path(false)).map_err(|e| e.to_string())?;
    let api_url = cfg.api_url().ok_or_else(|| "no server configured".to_string())?;
    let api_key = cfg
        .api_key
        .clone()
        .ok_or_else(|| "no API key configured".to_string())?;
    let t = peerdesk_agent::api_client::fetch_turn_credentials(&api_url, &api_key)
        .await
        .map_err(|e| e.to_string())?;
    let stun: Vec<String> = t.urls.iter().filter(|u| u.starts_with("stun:")).cloned().collect();
    let turn: Vec<String> = t.urls.iter().filter(|u| u.starts_with("turn:")).cloned().collect();
    let mut servers = Vec::new();
    if !stun.is_empty() {
        servers.push(IceServer { urls: stun, username: None, credential: None });
    }
    if !turn.is_empty() {
        servers.push(IceServer {
            urls: turn,
            username: Some(t.username),
            credential: Some(t.credential),
        });
    }
    Ok(servers)
}

/// Android builds don't link the agent crate (no host capability), so there's no
/// Config/API key to fetch TURN with — the viewer falls back to public STUN
/// (empty list → STUN-only in the frontend).
#[cfg(target_os = "android")]
#[tauri::command]
async fn get_turn_credentials() -> Result<Vec<IceServer>, String> {
    Ok(Vec::new())
}

#[tauri::command]
fn get_agent_log() -> Vec<String> {
    LOG_BUFFER
        .lock()
        .map(|q| q.iter().cloned().collect())
        .unwrap_or_default()
}

// ── get_agent_status ──────────────────────────────────────────────────────────

#[derive(serde::Serialize, Clone)]
pub struct AgentStatusResponse {
    running: bool,
    peer_id: String,
    approval_status: String,
    server_url: Option<String>,
    access_mode: String,
    /// Plaintext access password if known (null for legacy configs — reset to set one).
    password: Option<String>,
    /// Whether this host has a password at all (a generated one shown in
    /// `password`, or one the host chose, never shown). Null when unknown:
    /// the service's config is not readable by the app.
    password_set: Option<bool>,
    /// Whether the host chose its own password, which is never shown. `password`
    /// beside it is the temporary one, and works too. Null like `password_set`.
    own_password: Option<bool>,
    /// The server lets both work at once.
    both_passwords: bool,
    /// Windows only: "running" | "stopped" when the PeerDesk service is
    /// installed and hosts this machine; the app then never hosts itself.
    managed_by_service: Option<String>,
}

#[cfg(not(target_os = "android"))]
fn access_mode_str(mode: &AccessMode) -> String {
    match mode {
        AccessMode::Full => "full",
        AccessMode::ViewOnly => "view_only",
        AccessMode::NoIncoming => "no_incoming",
    }
    .to_string()
}

/// When the Windows service is installed it owns the machine's host identity:
/// report what it publishes in `status.json` (readable unelevated by direct
/// path — the directory itself is never listed). Still `Some` with an empty
/// peer ID when status.json is missing or unreadable, so the app does not fall
/// back to hosting its own embedded agent. `None` elsewhere / not installed.
/// A legacy `--silent` registration from pre-0.6.3 installers (it never
/// started) and SCM errors other than access denied count as not installed
/// (`peerdesk_agent::service::classify_service`), so the app keeps hosting.
#[cfg(not(target_os = "android"))]
fn service_managed_status() -> Option<AgentStatusResponse> {
    #[cfg(windows)]
    {
        use peerdesk_agent::service::{service_state, ServiceState};
        let state = service_state();
        let managed = match state {
            ServiceState::NotInstalled => return None,
            ServiceState::Running => "running",
            ServiceState::Stopped => "stopped",
        };
        let status = peerdesk_agent::machine::read_status(&peerdesk_agent::machine::default_dir());
        let settings = AppSettings::load(&AppSettings::settings_path(false)).unwrap_or_default();
        Some(AgentStatusResponse {
            running: state == ServiceState::Running,
            peer_id: status.as_ref().map(|s| s.peer_id.clone()).unwrap_or_default(),
            approval_status: "standalone".to_string(),
            server_url: status.and_then(|s| s.server_url),
            access_mode: access_mode_str(&settings.access_mode),
            password: None,
            password_set: None,
            own_password: None,
            both_passwords: false,
            managed_by_service: Some(managed.to_string()),
        })
    }
    #[cfg(not(windows))]
    None
}

/// The service can be installed while this app is already hosting. The
/// embedded host then holds the machine's peer ID on the server, which rejects
/// the service helper's registration, so it is stopped. Used by the status
/// poll and by the background watcher (which also covers an app closed to the
/// tray, where nothing polls).
#[cfg(not(target_os = "android"))]
fn stop_embedded_host(s: &mut AgentState) {
    if let Some(h) = s.task.take() {
        h.abort();
        s.running = false;
        s.permissions_tx = None;
        tracing::info!("The PeerDesk service hosts this machine; stopped the app's own host");
    }
}

/// Every ~5 s while `host` runs, checks whether the service now manages this
/// machine and stops the embedded host if so. Windows only (the service exists
/// only there).
#[cfg(windows)]
fn watch_for_service_takeover(state: SharedAgentState, host: tokio::task::AbortHandle) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(std::time::Duration::from_secs(5));
        tick.tick().await; // the first tick is immediate; start_agent just checked
        loop {
            tick.tick().await;
            if host.is_finished() {
                break;
            }
            let managed = tokio::task::spawn_blocking(|| service_managed_status().is_some())
                .await
                .unwrap_or(false);
            if managed {
                let mut s = state.lock().await;
                // Only one embedded host runs at a time, so while this one is
                // alive the recorded task is this one.
                if !host.is_finished() {
                    stop_embedded_host(&mut s);
                }
                break;
            }
        }
    });
}

#[tauri::command]
async fn get_agent_status(
    state: State<'_, SharedAgentState>,
) -> Result<AgentStatusResponse, String> {
    #[cfg_attr(target_os = "android", allow(unused_mut))]
    let mut s = state.lock().await;

    #[cfg(not(target_os = "android"))]
    {
        if let Some(managed) = service_managed_status() {
            stop_embedded_host(&mut s);
            return Ok(managed);
        }
        let cfg = Config::load(&Config::config_path(false)).ok();
        let settings = AppSettings::load(&AppSettings::settings_path(false)).unwrap_or_default();

        let approval_status = approval_status(
            cfg.as_ref().and_then(|c| c.api_key.as_deref()).is_some(),
            s.registration.as_ref().map(|r| *r.borrow()).unwrap_or_default(),
        );

        let access_mode = access_mode_str(&settings.access_mode);
        let both = s.temporary_works.as_ref().is_some_and(|w| *w.borrow());
        let shown = read_visible_password();
        let own = cfg.as_ref().map(|c| has_own_password(c, shown.as_deref()));

        Ok(AgentStatusResponse {
            running: s.running,
            peer_id: cfg.as_ref().map(|c| c.peer_id.clone()).unwrap_or_default(),
            approval_status,
            password_set: cfg.as_ref().map(|c| !c.password_hash.is_empty()),
            server_url: cfg.and_then(|c| c.server_url),
            access_mode,
            // Where only one works, the one on disk does not.
            password: shown.filter(|_| both || own != Some(true)),
            own_password: own,
            both_passwords: both,
            managed_by_service: None,
        })
    }

    #[cfg(target_os = "android")]
    Ok(AgentStatusResponse {
        running: s.running,
        peer_id: s.peer_id.clone(),
        approval_status: "standalone".to_string(),
        server_url: None,
        access_mode: "full".to_string(),
        password: None,
        password_set: None,
        own_password: None,
        both_passwords: false,
        managed_by_service: None,
    })
}

// ── start_agent ───────────────────────────────────────────────────────────────

/// The embedded agent's config. It never updates itself: the Tauri updater
/// owns the desktop app's binary.
#[cfg(not(target_os = "android"))]
fn embedded_agent_config(
    server_url: Option<String>,
    api_key: Option<String>,
    approval_tx: tokio::sync::mpsc::Sender<ApprovalRequest>,
    show_remote_cursor: bool,
    permissions: tokio::sync::watch::Receiver<peerdesk_agent::permissions::Profiles>,
    password_kind: peerdesk_agent::permissions::PasswordKind,
    temporary: Option<peerdesk_agent::permissions::Credentials>,
) -> AgentConfig {
    AgentConfig {
        password: String::new(),
        server_url,
        api_key,
        display_index: 0,
        location: peerdesk_agent::config::ConfigLocation::User { portable: false },
        approval_tx: Some(approval_tx),
        show_remote_cursor,
        permissions,
        password_kind,
        temporary,
        temporary_works: None,
        host_mode: peerdesk_agent::HostMode::User,
        self_update: false,
        registration_tx: None,
        sessions: Default::default(),
    }
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
async fn start_agent(
    app: tauri::AppHandle,
    state: State<'_, SharedAgentState>,
) -> Result<AgentStatusResponse, String> {
    start_embedded(app, Arc::clone(state.inner())).await
}

/// Stop the embedded host and, if it was running, start it again at once, so
/// it re-registers with what is now in its config. Signaling keeps the
/// password the host announced when it registered, and drops it when that
/// connection closes: this is what makes a new password apply (and the old
/// one stop working) without the user restarting anything.
#[cfg(not(target_os = "android"))]
async fn restart_embedded(app: tauri::AppHandle, state: SharedAgentState) -> Result<(), String> {
    let was_running = {
        let mut s = state.lock().await;
        let task = s.task.take();
        if let Some(h) = &task {
            h.abort();
        }
        s.running = false;
        s.permissions_tx = None;
        task.is_some()
    };
    if !was_running {
        return Ok(());
    }
    // Let the aborted host close its signaling socket first. A registration
    // that still races it is refused (`peer_id_in_use`) and simply retried.
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    start_embedded(app, state).await.map(drop)
}

#[cfg(not(target_os = "android"))]
async fn start_embedded(
    app: tauri::AppHandle,
    state: SharedAgentState,
) -> Result<AgentStatusResponse, String> {
    // The installed service hosts this machine: never start a second host
    // (it would register a different identity with the user's config).
    if let Some(managed) = service_managed_status() {
        return Ok(managed);
    }
    {
        let mut s = state.lock().await;
        if s.running {
            return Err("Agent is already running".into());
        }
        s.running = true; // reserve the slot atomically
    }

    let settings = AppSettings::load(&AppSettings::settings_path(false)).unwrap_or_default();
    let config_path = Config::config_path(false);

    let was_new = !config_path.exists();
    let generated = generate_simple_password();
    // For an existing config the password argument is only used to fill in a
    // missing HMAC key, and only if it is the config's real password: the one
    // on screen is the best candidate, a fresh one never matches.
    let candidate = if was_new {
        generated.clone()
    } else {
        read_visible_password().unwrap_or_else(|| generated.clone())
    };
    let cfg = match Config::load_or_create(
        &config_path,
        &candidate,
        std::env::var("PEERDESK_SERVER").ok().as_deref(),
        std::env::var("API_KEY")
            .ok()
            .filter(|t| !t.is_empty())
            .as_deref(),
    ) {
        Ok(cfg) => cfg,
        Err(e) => {
            // Release the slot reserved above, or no later start could run.
            state.lock().await.running = false;
            return Err(e.to_string());
        }
    };
    if was_new {
        // Brand-new config: the generated plaintext is the access password.
        write_visible_password(&generated);
    }

    let peer_id = cfg.peer_id.clone();
    let server_url = cfg.server_url.clone();
    {
        let mut s = state.lock().await;
        s.peer_id = peer_id.clone();
    }

    // Attended-approval bridge: agent → UI dialog → agent.
    let (approval_tx, mut approval_rx) = tokio::sync::mpsc::channel::<ApprovalRequest>(8);
    {
        let app = app.clone();
        let bridge_state = Arc::clone(&state);
        tokio::spawn(async move {
            while let Some(req) = approval_rx.recv().await {
                let ApprovalRequest {
                    viewer_id,
                    remote_ip,
                    viewer_name,
                    profile,
                    reply,
                } = req;
                let current = tokio::task::spawn_blocking(|| {
                    AppSettings::load(&AppSettings::settings_path(false)).unwrap_or_default()
                })
                .await
                .unwrap_or_default();
                let settled = settled_by_settings(&current, profile);
                // Before anyone is asked: what macOS holds back. Without the
                // screen there is nothing to see, so the person here is told
                // and the request is turned down.
                if settled != Some(Decision::AccessOff) {
                    let wants_control =
                        peerdesk_agent::permissions::resolve(&current, profile).input;
                    if let Some(held) = permissions::held_now(wants_control) {
                        tracing::info!(
                            viewer_id = %viewer_id,
                            screen = held.screen,
                            control = held.control,
                            "macOS holds back what this connection needs"
                        );
                        #[cfg(desktop)]
                        windows::show_main(&app);
                        let _ = app.emit(
                            "mac-held-back",
                            serde_json::json!({
                                "name": viewer_name,
                                "remote_ip": remote_ip,
                                "refused": held.screen,
                            }),
                        );
                        if held.screen {
                            let _ = reply.send(Decision::ScreenNotAllowed);
                            continue;
                        }
                    }
                }
                if let Some(decision) = settled {
                    tracing::info!(
                        viewer_id = %viewer_id,
                        remote_ip = %remote_ip,
                        decision = ?decision,
                        "Connection request decided by the host settings"
                    );
                    let _ = reply.send(decision);
                    continue;
                }
                let pending = PendingApproval {
                    remote_ip,
                    name: viewer_name,
                    can: serde_json::to_value(peerdesk_agent::permissions::resolve(&current, profile))
                        .unwrap_or_default(),
                    profile: profile_name(profile),
                    reply,
                };
                let shown = pending.shown(&viewer_id);
                {
                    let mut s = bridge_state.lock().await;
                    s.pending_order.push(viewer_id.clone());
                    s.pending_approvals.insert(viewer_id, pending);
                }
                // Someone has to answer within a minute, and the window may be in
                // the tray or behind what they are working on.
                #[cfg(desktop)]
                windows::show_main(&app);
                // Emit as a fast path; the UI also polls get_pending_approval so
                // it works even if the event doesn't reach the webview.
                let _ = app.emit("approval-request", shown);
            }
        });
    }

    let had_key = cfg.api_key.is_some();
    let (permissions_tx, permissions_rx) =
        tokio::sync::watch::channel(peerdesk_agent::permissions::resolve_profiles(&settings));
    let (registration_tx, registration_rx) =
        tokio::sync::watch::channel(peerdesk_agent::Registration::default());
    let temporary_tx;
    {
        let mut s = state.lock().await;
        s.permissions_tx = Some(permissions_tx);
        s.registration = Some(registration_rx);
        // What the server said last holds until it answers again: a new
        // password restarts this, and the one on screen must not blink.
        let known = s.temporary_works.as_ref().is_some_and(|w| *w.borrow());
        let (tx, rx) = tokio::sync::watch::channel(known);
        s.temporary_works = Some(rx);
        temporary_tx = tx;
    }
    // Every password change restarts this host (`restart_embedded`), so what is
    // read here holds for the whole run. bcrypt may run: off the runtime.
    let (password_kind, temporary) = {
        let cfg = cfg.clone();
        tokio::task::spawn_blocking(move || {
            let kind = password_kind_of(&cfg, &password_file_path());
            (kind, temporary_beside(kind))
        })
        .await
        // A panicked check falls back to the restricted profile.
        .unwrap_or((peerdesk_agent::permissions::PasswordKind::Generated, None))
    };
    tracing::info!(?password_kind, "embedded host password kind");
    let mut agent_cfg = embedded_agent_config(
        cfg.server_url,
        cfg.api_key,
        approval_tx,
        settings.show_remote_cursor,
        permissions_rx,
        password_kind,
        temporary,
    );
    agent_cfg.registration_tx = Some(registration_tx);
    agent_cfg.temporary_works = Some(temporary_tx);
    agent_cfg.sessions = Arc::clone(&app.state::<host::Sessions>().0);

    let state_arc = Arc::clone(&state);
    let handle = tokio::spawn(async move {
        if let Err(e) = run_agent(agent_cfg).await {
            tracing::error!("Agent stopped: {}", e);
        }
        let mut s = state_arc.lock().await;
        s.running = false;
        s.task = None;
        s.permissions_tx = None;
    });
    {
        let mut s = state.lock().await;
        s.task = Some(handle.abort_handle());
    }
    #[cfg(windows)]
    watch_for_service_takeover(Arc::clone(&state), handle.abort_handle());

    let access_mode = access_mode_str(&settings.access_mode);
    let both = state.lock().await.temporary_works.as_ref().is_some_and(|w| *w.borrow());
    let own = password_kind == peerdesk_agent::permissions::PasswordKind::Permanent;

    Ok(AgentStatusResponse {
        running: true,
        peer_id,
        approval_status: approval_status(had_key, peerdesk_agent::Registration::Unknown),
        server_url,
        access_mode,
        password: read_visible_password().filter(|_| both || !own),
        password_set: Some(!cfg.password_hash.is_empty()),
        own_password: Some(own),
        both_passwords: both,
        managed_by_service: None,
    })
}

#[cfg(target_os = "android")]
#[tauri::command]
async fn start_agent(_state: State<'_, SharedAgentState>) -> Result<AgentStatusResponse, String> {
    Err("Host mode is not supported on Android (viewer only)".into())
}

// ── stop_agent ────────────────────────────────────────────────────────────────

#[tauri::command]
async fn stop_agent(state: State<'_, SharedAgentState>) -> Result<(), String> {
    let mut s = state.lock().await;
    if let Some(handle) = s.task.take() {
        handle.abort();
    }
    s.running = false;
    #[cfg(not(target_os = "android"))]
    {
        s.permissions_tx = None;
    }
    Ok(())
}

// ── theme ────────────────────────────────────────────────────────────────────
//
// The account's desktop theme, fetched here and injected by the page as text
// (see theme_cache.rs). Android links no agent config, so it has no server to
// ask and keeps the bundled look.

#[cfg(not(target_os = "android"))]
fn theme_context(
    app: &tauri::AppHandle,
) -> Option<(theme_cache::ThemeCache, String, Option<String>)> {
    let cfg = Config::load(&Config::config_path(false)).ok()?;
    let api_url = cfg.api_url()?;
    // Only a durable key identifies the machine's account; an unredeemed
    // registration token would be refused, so it is not sent.
    let api_key = if cfg.has_durable_api_key() { cfg.api_key.clone() } else { None };
    let dir = app.path().app_data_dir().ok()?.join("theme");
    Some((theme_cache::ThemeCache::new(dir), api_url, api_key))
}

/// The cached theme CSS for the configured server, or None (no server, or
/// nothing cached yet). Instant and offline: the page applies it first.
#[tauri::command]
async fn theme_css_cached(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(not(target_os = "android"))]
    {
        Ok(theme_context(&app).and_then(|(cache, api_url, _)| cache.load(&api_url)))
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Ok(None)
    }
}

/// Fetch the theme CSS from the server, cache it, and return it. None when no
/// server is configured; an error when the server could not be reached, in
/// which case the page keeps what it already applied.
#[tauri::command]
async fn theme_css_refresh(app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(not(target_os = "android"))]
    {
        let Some((cache, api_url, api_key)) = theme_context(&app) else {
            return Ok(None);
        };
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        theme_cache::refresh(&cache, &client, &api_url, api_key.as_deref())
            .await
            .map(Some)
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Ok(None)
    }
}

// ── get_settings ─────────────────────────────────────────────────────────────

#[tauri::command]
async fn get_settings() -> Result<serde_json::Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        let s = AppSettings::load(&AppSettings::settings_path(false)).unwrap_or_default();
        serde_json::to_value(&s).map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    Ok(serde_json::json!({}))
}

// ── save_settings ─────────────────────────────────────────────────────────────

#[tauri::command]
async fn save_settings(
    app: tauri::AppHandle,
    settings: serde_json::Value,
    state: State<'_, SharedAgentState>,
) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let s: AppSettings = serde_json::from_value(settings).map_err(|e| e.to_string())?;
        let path = AppSettings::settings_path(false);
        #[cfg(desktop)]
        let started_itself = AppSettings::load(&path).is_ok_and(|old| old.start_on_boot);
        s.save(&path).map_err(|e| e.to_string())?;
        // After the save: the rest of the settings count even if the system
        // refuses this one.
        #[cfg(desktop)]
        let autostart = if s.start_on_boot == started_itself {
            Ok(())
        } else {
            autostart::set(s.start_on_boot, &app.package_info().name)
        };

        // A running agent reads this when the next session starts, so the
        // change lands without a restart and without cutting the session in
        // progress. No agent running means nothing to tell.
        let tx = state.lock().await.permissions_tx.clone();
        if let Some(tx) = tx {
            let _ = tx.send(peerdesk_agent::permissions::resolve_profiles(&s));
        }
        #[cfg(desktop)]
        if let Some(rules) = app.try_state::<host::Rules>() {
            rules.0.send_replace((&s).into());
        }
        // The other windows show some of these too.
        let _ = app.emit("settings-changed", &s);
        #[cfg(desktop)]
        autostart.map_err(|e| format!("start at login: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, settings, state);
        Ok(())
    }
}

// ── update_state ─────────────────────────────────────────────────────────────

#[tauri::command]
async fn get_update_state() -> Result<serde_json::Value, String> {
    #[cfg(not(target_os = "android"))]
    {
        let st = update_state::UpdateState::load(&update_state::state_path());
        serde_json::to_value(&st).map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    Ok(serde_json::json!({}))
}

#[tauri::command]
async fn save_update_state(state: serde_json::Value) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let st: update_state::UpdateState =
            serde_json::from_value(state).map_err(|e| e.to_string())?;
        st.save(&update_state::state_path()).map_err(|e| e.to_string())
    }
    #[cfg(target_os = "android")]
    {
        let _ = state;
        Ok(())
    }
}

// ── apply_config_link ─────────────────────────────────────────────────────────

/// People type `desk.example.com`. Without a scheme nothing can be sent there,
/// and the window, which would look for it inside the app, says it is fine.
#[cfg(not(target_os = "android"))]
fn full_address(typed: &str) -> String {
    let typed = typed.trim();
    if typed.is_empty() || typed.contains("://") {
        typed.to_string()
    } else {
        format!("https://{typed}")
    }
}

#[tauri::command]
async fn apply_config_link(
    state: State<'_, SharedAgentState>,
    url: String,
) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let stripped = url
            .strip_prefix("peerdesk://setup?")
            .ok_or_else(|| "Invalid config link — must start with peerdesk://setup?".to_string())?;

        let mut server: Option<String> = None;
        let mut api_key: Option<String> = None;
        let mut password: Option<String> = None;

        for pair in stripped.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                let decoded = v
                    .replace("%3A", ":")
                    .replace("%2F", "/")
                    .replace("%40", "@")
                    .replace("%3D", "=");
                match k {
                    "server" => server = Some(full_address(&decoded)),
                    "api_key" | "api_token" => api_key = Some(decoded),
                    "password" => password = Some(decoded),
                    _ => {}
                }
            }
        }

        let config_path = Config::config_path(false);
        // Empty password leaves an existing config's hash/hmac untouched.
        let pw = password.as_deref().unwrap_or("");
        Config::load_or_create(&config_path, pw, server.as_deref(), api_key.as_deref())
            .map_err(|e| e.to_string())?;

        // Stop the agent so the UI can restart it with the new server/key,
        // making "Apply & Reconnect" actually reconnect and register.
        {
            let mut s = state.lock().await;
            if let Some(h) = s.task.take() {
                h.abort();
            }
            s.running = false;
            s.permissions_tx = None;
        }
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        let _ = (&state, url);
        Ok(())
    }
}

/// A `peerdesk://setup` link opened from a browser and not yet shown, once.
/// Nothing on a phone: it is joined by typing the server.
#[tauri::command]
fn take_setup_link(app: tauri::AppHandle) -> Option<String> {
    #[cfg(desktop)]
    {
        setup_link::take(&app)
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        None
    }
}

// ── reset_password ────────────────────────────────────────────────────────────

/// Make a new temporary password and apply it at once. `keep_own`: the
/// person's own password, if they set one, stays; otherwise this takes its
/// place.
#[tauri::command]
async fn reset_password(
    app: tauri::AppHandle,
    state: State<'_, SharedAgentState>,
    keep_own: bool,
) -> Result<String, String> {
    #[cfg(not(target_os = "android"))]
    {
        if service_managed_status().is_some() {
            return Err(
                "This device is managed by the PeerDesk service; its password is set by the administrator"
                    .into(),
            );
        }
        let new_pw = generate_simple_password();
        let config_path = Config::config_path(false);
        let own = keep_own
            && Config::load(&config_path)
                .is_ok_and(|c| has_own_password(&c, read_visible_password().as_deref()));
        if !own {
            // Locked read-modify-write: the embedded agent may be saving its
            // update policy to the same file right now.
            Config::set_password(&config_path, &new_pw).map_err(|e| e.to_string())?;
        }
        write_visible_password(&new_pw);

        // The signaling server holds the hmac_key the agent registered with at
        // startup: restart the host so it re-registers with the new password.
        restart_embedded(app, Arc::clone(state.inner())).await?;
        Ok(new_pw)
    }
    #[cfg(target_os = "android")]
    {
        let _ = (&app, &state, keep_own);
        Err("Not supported on Android".into())
    }
}

// ── set_password ──────────────────────────────────────────────────────────────

/// Set a password the host chose (the "permanent" password), to work beside the
/// temporary one, and apply it at once. Errors are codes the UI translates:
/// `service_managed` when the installed service owns this machine's config
/// (the app may not write it; see `service_password_command`), or a
/// `peerdesk_agent::password::PasswordError` code. `ask`: whether someone here
/// still has to let in whoever uses it.
#[tauri::command]
async fn set_password(
    app: tauri::AppHandle,
    state: State<'_, SharedAgentState>,
    password: String,
    ask: bool,
) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        if service_managed_status().is_some() {
            return Err("service_managed".into());
        }
        // bcrypt is slow on purpose: keep it off the async runtime's threads.
        tokio::task::spawn_blocking(move || {
            // The answer first: the password must never work for a moment
            // under the one given for the password it replaces.
            let path = AppSettings::settings_path(false);
            let mut settings = AppSettings::load(&path).unwrap_or_default();
            let before = settings.ask_with_own_password.replace(ask);
            settings.save(&path).map_err(|e| e.to_string())?;
            let applied =
                apply_chosen_password(&Config::config_path(false), &password_file_path(), &password);
            if applied.is_err() {
                settings.ask_with_own_password = before;
                let _ = settings.save(&path);
            }
            applied
        })
        .await
        .map_err(|e| e.to_string())??;
        // The password is saved by now. A host that does not start again says
        // so where its status is shown.
        if let Err(e) = restart_embedded(app, Arc::clone(state.inner())).await {
            tracing::error!("host did not start again with the new password: {e}");
        }
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        let _ = (&app, &state, password, ask);
        Err("Not supported on Android".into())
    }
}

/// When the installed PeerDesk service hosts this machine, the command an
/// administrator runs to set its password (the app may not write the
/// service's config). `None` when the app hosts itself.
#[tauri::command]
async fn service_password_command() -> Option<String> {
    #[cfg(not(target_os = "android"))]
    {
        tokio::task::spawn_blocking(|| {
            service_managed_status()
                .map(|_| peerdesk_agent::service::admin_set_password_command())
        })
        .await
        .ok()
        .flatten()
    }
    #[cfg(target_os = "android")]
    None
}

// ── approval polling ──────────────────────────────────────────────────────────

/// The UI polls this for the oldest pending connection request. Returning it via
/// a command (rather than relying only on an event) makes the prompt reliable.
#[tauri::command]
async fn get_pending_approval(
    state: State<'_, SharedAgentState>,
) -> Result<Option<serde_json::Value>, String> {
    let s = state.lock().await;
    for viewer_id in &s.pending_order {
        if let Some(p) = s.pending_approvals.get(viewer_id) {
            return Ok(Some(p.shown(viewer_id)));
        }
    }
    Ok(None)
}

/// Called by the UI with the answer to an incoming connection: "allow",
/// "watch" (let in, mouse and keyboard held back) or "unanswered" (the time
/// ran out). Anything else declines.
#[tauri::command]
async fn respond_approval(
    state: State<'_, SharedAgentState>,
    viewer_id: String,
    answer: String,
) -> Result<(), String> {
    let mut s = state.lock().await;
    s.pending_order.retain(|v| v != &viewer_id);
    if let Some(p) = s.pending_approvals.remove(&viewer_id) {
        #[cfg(not(target_os = "android"))]
        let _ = p.reply.send(match answer.as_str() {
            "allow" => Decision::Allow,
            "watch" => Decision::WatchOnly,
            "unanswered" => Decision::Unanswered,
            _ => Decision::Decline,
        });
        #[cfg(target_os = "android")]
        let _ = (p, &answer);
    }
    Ok(())
}

// ── get_security_code ─────────────────────────────────────────────────────────

#[tauri::command]
async fn get_security_code(
    state: State<'_, SharedAgentState>,
) -> Result<Option<String>, String> {
    let guard = state.lock().await;
    Ok(guard.security_code.clone())
}

// ── check_for_update / download_and_install_update ─────────────────────────────

#[derive(Debug, Clone, serde::Serialize)]
struct UpdateInfo {
    version: String,
    current_version: String,
    notes: String,
    pub_date: String,
}

/// Build the Tauri updater endpoint from the client's configured server URL,
/// so a client bound to server X updates from X. None if no server configured.
#[cfg(not(target_os = "android"))]
fn updater_endpoint() -> Option<String> {
    let api = match service_managed_status() {
        // The service owns the setup; this app may have none of its own.
        Some(managed) => format!("{}/api", managed.server_url?.trim_end_matches('/')),
        None => Config::load(&Config::config_path(false)).ok()?.api_url()?,
    };
    // Doubled braces so format! emits Tauri's literal {{target}} placeholders.
    Some(format!(
        "{api}/releases/update/{{{{target}}}}/{{{{arch}}}}/{{{{current_version}}}}"
    ))
}

#[tauri::command]
async fn check_for_update(app: tauri::AppHandle) -> Result<Option<UpdateInfo>, String> {
    #[cfg(not(target_os = "android"))]
    {
        use tauri_plugin_updater::UpdaterExt;
        let endpoint = updater_endpoint().ok_or("No server configured")?;
        let url = endpoint.parse().map_err(|_| "Invalid updater endpoint".to_string())?;
        let updater = app
            .updater_builder()
            .endpoints(vec![url])
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?;
        match updater.check().await {
            Ok(Some(u)) => Ok(Some(UpdateInfo {
                version: u.version.clone(),
                current_version: u.current_version.clone(),
                notes: u.body.clone().unwrap_or_default(),
                pub_date: u.date.map(|d| d.to_string()).unwrap_or_default(),
            })),
            Ok(None) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Err("in-app update is not available on Android".into())
    }
}

#[tauri::command]
async fn download_and_install_update(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        use tauri_plugin_updater::UpdaterExt;
        let endpoint = updater_endpoint().ok_or("No server configured")?;
        let url = endpoint.parse().map_err(|_| "Invalid updater endpoint".to_string())?;
        let updater = app
            .updater_builder()
            .endpoints(vec![url])
            .map_err(|e| e.to_string())?
            .build()
            .map_err(|e| e.to_string())?;
        let update = updater
            .check()
            .await
            .map_err(|e| e.to_string())?
            .ok_or("No update available")?;

        let mut downloaded: u64 = 0;
        let app_for_progress = app.clone();
        let app_for_finish = app.clone();
        // The new version is started in place of this one: with its window, and
        // knowing whom it cut off. The Windows installers end this process.
        #[cfg(desktop)]
        host::before_update(&app);
        let installed = update
            .download_and_install(
                move |chunk, total| {
                    downloaded += chunk as u64;
                    let _ = app_for_progress.emit(
                        "update://progress",
                        serde_json::json!({ "downloaded": downloaded, "total": total }),
                    );
                },
                move || {
                    let _ = app_for_finish.emit("update://finished", ());
                },
            )
            .await;
        if let Err(e) = installed {
            #[cfg(desktop)]
            host::update_failed();
            return Err(e.to_string());
        }

        app.restart();
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Err("in-app update is not available on Android".into())
    }
}

// ── Tauri app ─────────────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_logging();
    let shared_state: SharedAgentState = Arc::new(Mutex::new(AgentState::default()));

    let mut builder = tauri::Builder::default()
        .manage(shared_state)
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_notification::init());

    #[cfg(desktop)]
    {
        // First, so a second launch never gets as far as starting its own
        // host: it just brings back the window of the copy already running,
        // which may be sitting hidden in the tray.
        builder = builder
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
                windows::show_main(app);
            }))
            // After single-instance: a link given to a second launch comes here.
            .plugin(tauri_plugin_deep_link::init())
            .manage(setup_link::Pending::default())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .manage(host::Sessions::default())
            .manage(host::BarPlace::default())
            .manage(windows::LeaveAfterSessions::default())
            .on_window_event(windows::on_event);
    }

    builder
        .invoke_handler(tauri::generate_handler![
            get_agent_status,
            start_agent,
            stop_agent,
            get_settings,
            save_settings,
            get_update_state,
            save_update_state,
            apply_config_link,
            take_setup_link,
            reset_password,
            set_password,
            service_password_command,
            get_security_code,
            respond_approval,
            get_pending_approval,
            get_agent_log,
            get_turn_credentials,
            check_for_update,
            download_and_install_update,
            clipboard::clipboard_native,
            clipboard::clipboard_read_text,
            clipboard::clipboard_write_text,
            theme_css_cached,
            theme_css_refresh,
            windows::set_tray_menu,
            windows::set_app_menu,
            windows::open_session_window,
            windows::focus_main_window,
            host::get_visitor,
            host::end_visitor_session,
            host::set_visitor_paused,
            host::fold_host_bar,
            host::connection_history,
            permissions::mac_permissions,
            permissions::mac_allow,
            permissions::reopen_app,
        ])
        .setup(|app| {
            #[cfg(desktop)]
            {
                peerdesk_agent::update::set_app_version(app.package_info().version.to_string());
                windows::set_up_tray(app.handle())?;
                host::watch(app.handle().clone());
                host::follow_pointer(app.handle().clone());
                setup_link::watch(app.handle());
                let settings = AppSettings::load(&AppSettings::settings_path(false)).unwrap_or_default();
                autostart::refresh(&settings, &app.package_info().name);
                let updated = host::after_update();
                host::follow_rules(app.handle(), &settings, updated.is_some_and(|u| u.cut_off));
                // The window is made hidden (tauri.conf.json). Started with the
                // session it stays so, unless closing it means leaving the app.
                // An update hands on how the old version was started.
                if updated.is_some() || !(autostart::started_in_background() && settings.minimize_to_tray) {
                    windows::show_main(app.handle());
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running PeerDesk")
        .run(|_app, _event| {
            #[cfg(desktop)]
            match _event {
                tauri::RunEvent::Exit => host::lock_before_leaving(_app),
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen { .. } => windows::reopened(_app),
                _ => {}
            }
        });
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;
    use peerdesk_agent::permissions::PermissionProfile;

    #[test]
    fn a_server_typed_without_https_is_still_an_address() {
        assert_eq!(full_address(" desk.example.com "), "https://desk.example.com");
        assert_eq!(full_address("192.0.2.7:8080"), "https://192.0.2.7:8080");
        assert_eq!(full_address("http://desk.example.com"), "http://desk.example.com");
        assert_eq!(full_address(""), "");
    }

    #[test]
    fn the_window_learns_that_the_machine_waits_or_was_rejected() {
        use peerdesk_agent::Registration::*;
        assert_eq!(approval_status(true, Unknown), "approved");
        assert_eq!(approval_status(true, Approved), "approved");
        assert_eq!(approval_status(true, Pending), "pending");
        assert_eq!(approval_status(true, Denied), "denied");
        assert_eq!(approval_status(false, Denied), "standalone");
    }

    #[test]
    fn the_embedded_agent_never_self_updates() {
        // The Tauri updater owns the desktop app's binary.
        let (approval_tx, _rx) = tokio::sync::mpsc::channel(1);
        let cfg = embedded_agent_config(
            None,
            None,
            approval_tx,
            true,
            peerdesk_agent::permissions::fixed(peerdesk_agent::permissions::Profiles::default()),
            peerdesk_agent::permissions::PasswordKind::Generated,
            None,
        );
        assert!(!cfg.self_update);
    }

    #[test]
    fn the_embedded_agent_runs_with_the_password_kind_it_is_given() {
        let (approval_tx, _rx) = tokio::sync::mpsc::channel(1);
        let cfg = embedded_agent_config(
            None,
            None,
            approval_tx,
            true,
            peerdesk_agent::permissions::fixed(peerdesk_agent::permissions::Profiles::default()),
            peerdesk_agent::permissions::PasswordKind::Generated,
            None,
        );
        assert_eq!(cfg.password_kind, peerdesk_agent::permissions::PasswordKind::Generated);
    }

    #[test]
    fn profile_names_match_the_agent_s_wire_names() {
        // The approval prompt and the `capabilities` message must name a
        // profile the same way, or the UI's lookup of one misses the other.
        use peerdesk_agent::permissions::PermissionProfile;
        for p in [PermissionProfile::Attended, PermissionProfile::Unattended] {
            assert_eq!(serde_json::to_value(p).unwrap(), profile_name(p));
        }
    }

    // ── requests the settings decide without asking ───────────────────────

    #[test]
    fn incoming_off_refuses_even_when_the_prompt_is_off() {
        let mut s = AppSettings::default();
        s.access_mode = AccessMode::NoIncoming;
        assert_eq!(settled_by_settings(&s, PermissionProfile::Attended), Some(Decision::AccessOff));
        s.show_approval_dialog = false;
        assert_eq!(settled_by_settings(&s, PermissionProfile::Attended), Some(Decision::AccessOff));
    }

    #[test]
    fn prompt_off_admits_in_full_and_view_only_modes() {
        for mode in [AccessMode::Full, AccessMode::ViewOnly] {
            let mut s = AppSettings::default();
            s.access_mode = mode;
            s.show_approval_dialog = false;
            assert_eq!(settled_by_settings(&s, PermissionProfile::Attended), Some(Decision::Automatic));
        }
    }

    #[test]
    fn each_password_has_its_own_answer_to_asking_first() {
        use PermissionProfile::{Attended, Unattended};
        // A file from before this existed: one switch for both.
        let mut s = AppSettings::default();
        assert_eq!(settled_by_settings(&s, Unattended), None);
        s.show_approval_dialog = false;
        assert_eq!(settled_by_settings(&s, Unattended), Some(Decision::Automatic));
        s.ask_with_own_password = Some(true);
        assert_eq!(settled_by_settings(&s, Unattended), None);
        s.show_approval_dialog = true;
        s.ask_with_own_password = Some(false);
        assert_eq!(settled_by_settings(&s, Attended), None);
        assert_eq!(settled_by_settings(&s, Unattended), Some(Decision::Automatic));
        s.access_mode = AccessMode::NoIncoming;
        assert_eq!(settled_by_settings(&s, Unattended), Some(Decision::AccessOff));
    }

    #[test]
    fn defaults_ask_the_host() {
        assert_eq!(settled_by_settings(&AppSettings::default(), PermissionProfile::Attended), None);
    }

    // ── which password a run admits viewers with ──────────────────────────

    #[test]
    fn a_host_showing_its_generated_password_runs_attended_sessions() {
        use peerdesk_agent::permissions::{select_profile, PasswordKind, PermissionProfile};
        let (config, visible) = pw_scratch("kind-generated");
        let cfg = Config::load_or_create(&config, "gen23456", None, None).unwrap();
        std::fs::write(&visible, "gen23456").unwrap();
        let kind = password_kind_of(&cfg, &visible);
        assert_eq!(kind, PasswordKind::Generated);
        assert_eq!(select_profile(kind), PermissionProfile::Attended);
    }

    #[test]
    fn a_host_with_a_chosen_password_runs_unattended_sessions() {
        use peerdesk_agent::permissions::{select_profile, PasswordKind, PermissionProfile};
        let (config, visible) = pw_scratch("kind-chosen");
        Config::load_or_create(&config, "gen23456", None, None).unwrap();
        std::fs::write(&visible, "gen23456").unwrap();
        apply_chosen_password(&config, &visible, "my permanent pw").unwrap();
        let kind = password_kind_of(&Config::load(&config).unwrap(), &visible);
        assert_eq!(kind, PasswordKind::Permanent);
        assert_eq!(select_profile(kind), PermissionProfile::Unattended);
    }

    #[test]
    fn a_stale_generated_password_on_disk_does_not_restrict_a_permanent_one() {
        // A setup link set a password and left the old password.txt behind.
        use peerdesk_agent::permissions::PasswordKind;
        let (config, visible) = pw_scratch("kind-stale");
        Config::load_or_create(&config, "gen23456", None, None).unwrap();
        std::fs::write(&visible, "gen23456").unwrap();
        Config::set_password(&config, "set-by-a-link").unwrap();
        let kind = password_kind_of(&Config::load(&config).unwrap(), &visible);
        assert_eq!(kind, PasswordKind::Permanent);
    }

    fn pw_scratch(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("pd-chosen-pw-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        (dir.join("config.json"), dir.join("password.txt"))
    }

    #[test]
    fn a_chosen_password_works_beside_the_generated_one_and_is_never_shown() {
        let (config, visible) = pw_scratch("replace");
        Config::load_or_create(&config, "gen23456", None, None).unwrap();
        std::fs::write(&visible, "gen23456").unwrap();

        apply_chosen_password(&config, &visible, "my permanent pw").unwrap();

        let cfg = Config::load(&config).unwrap();
        assert!(bcrypt::verify("my permanent pw", &cfg.password_hash).unwrap());
        assert!(!bcrypt::verify("gen23456", &cfg.password_hash).unwrap());
        assert_eq!(
            cfg.hmac_key,
            Some(peerdesk_agent::config::derive_hmac_key("my permanent pw"))
        );
        // The generated one stays, to be shown and to work beside it; the
        // chosen one is never written in clear.
        assert_eq!(std::fs::read_to_string(&visible).unwrap(), "gen23456");
        assert!(has_own_password(&cfg, Some("gen23456")));
    }

    #[test]
    fn choosing_the_password_on_the_screen_takes_it_off_the_screen() {
        let (config, visible) = pw_scratch("same");
        Config::load_or_create(&config, "gen23456", None, None).unwrap();
        std::fs::write(&visible, "gen23456").unwrap();
        apply_chosen_password(&config, &visible, "gen23456").unwrap();
        assert_eq!(std::fs::read_to_string(&visible).unwrap(), "");
    }

    #[test]
    fn only_a_chosen_password_counts_as_ones_own() {
        let (config, _) = pw_scratch("own");
        let mut cfg = Config::load_or_create(&config, "gen23456", None, None).unwrap();
        assert!(!has_own_password(&cfg, Some("gen23456")));
        assert!(has_own_password(&cfg, Some("other234")));
        assert!(has_own_password(&cfg, None));
        cfg.hmac_key = None;
        assert!(!has_own_password(&cfg, Some("gen23456")));
        assert!(has_own_password(&cfg, Some("other234")));
        cfg.password_hash = String::new();
        assert!(!has_own_password(&cfg, None));
    }

    #[test]
    fn a_refused_password_changes_nothing() {
        let (config, visible) = pw_scratch("refused");
        Config::load_or_create(&config, "gen23456", None, None).unwrap();
        std::fs::write(&visible, "gen23456").unwrap();

        assert_eq!(
            apply_chosen_password(&config, &visible, "short").unwrap_err(),
            "password_too_short"
        );
        assert_eq!(
            apply_chosen_password(&config, &visible, " padded pw ").unwrap_err(),
            "password_edge_whitespace"
        );

        let cfg = Config::load(&config).unwrap();
        assert!(bcrypt::verify("gen23456", &cfg.password_hash).unwrap());
        assert_eq!(std::fs::read_to_string(&visible).unwrap(), "gen23456");
    }

    #[test]
    fn a_chosen_password_creates_the_config_of_a_host_that_never_ran() {
        let (config, visible) = pw_scratch("fresh");
        apply_chosen_password(&config, &visible, "my permanent pw").unwrap();
        let cfg = Config::load(&config).unwrap();
        assert!(bcrypt::verify("my permanent pw", &cfg.password_hash).unwrap());
        assert_eq!(cfg.peer_id.len(), 9);
        assert!(!visible.exists());
    }
}
