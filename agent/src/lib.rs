pub mod api_client;
// Audio and the clipboard are GUI-host capabilities. Both modules stay in the
// headless build: their framing, sync and lifecycle logic is plain Rust, and
// only their system backends (capture/encoder, arboard) are feature-gated.
pub mod audio;
pub mod capture;
pub mod clipboard;
pub mod config;
pub mod cursor;
pub mod desktop_switch;
pub mod display;
pub mod encode;
pub mod file_transfer;
pub mod input;
pub mod permissions;
pub mod logging;
pub mod machine;
pub mod macos;
pub mod mode;
pub mod password;
pub mod quality;
pub mod service;
pub mod session_gate;
pub mod session_rules;
pub mod history;
pub mod signaling;
pub mod terminal;
pub mod update;
pub mod webrtc_peer;
pub mod winservice;

use anyhow::Result;
use permissions::PasswordKind;
use session_gate::LetIn;
use tracing::info;

pub use config::Config;

/// An incoming connection awaiting the host's decision. The agent sends one of
/// these over `AgentConfig::approval_tx` and waits on `reply` for accept/reject.
#[derive(Debug)]
pub struct ApprovalRequest {
    pub viewer_id: String,
    pub remote_ip: String,
    /// The account's name, when the viewer is signed in.
    pub viewer_name: Option<String>,
    /// The permission profile the session will run under if accepted, so the
    /// host can see what they are agreeing to.
    pub profile: crate::config::PermissionProfile,
    pub reply: tokio::sync::oneshot::Sender<Decision>,
}

/// What this machine answers to a connection request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allow,
    /// Let in because nobody is asked on this machine.
    Automatic,
    /// Let in with the mouse and keyboard held back, until given.
    WatchOnly,
    Decline,
    /// Nobody here answered in time.
    Unanswered,
    /// The settings let nobody in, so nobody was asked.
    AccessOff,
    /// macOS does not let this app show the screen yet: there would be
    /// nothing to see.
    ScreenNotAllowed,
}

/// Who is hosting. `ServiceHelper` is the SYSTEM process the Windows service
/// launches into the console session: machine identity, no UI, and it keeps
/// the public `status.json` current. Everything else is `User`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum HostMode {
    #[default]
    User,
    ServiceHelper,
}

/// Where this machine stands with the server's administrator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Registration {
    /// Not answered yet, or the server was unreachable when registering.
    #[default]
    Unknown,
    Approved,
    /// Registered, and not hosting until an administrator approves it.
    Pending,
    /// Rejected; the agent stops.
    Denied,
}

fn report_registration(
    tx: &Option<tokio::sync::watch::Sender<Registration>>,
    approval_status: &str,
) {
    let Some(tx) = tx else { return };
    tx.send_replace(match approval_status {
        "approved" => Registration::Approved,
        "pending" => Registration::Pending,
        "denied" => Registration::Denied,
        _ => Registration::Unknown,
    });
}

#[derive(Debug, Clone)]
pub struct AgentConfig {
    /// Told what the server says about this machine when it registers, and when
    /// that changes while waiting for approval. The desktop window shows it; an
    /// agent with no window leaves it `None`.
    pub registration_tx: Option<tokio::sync::watch::Sender<Registration>>,
    pub password: String,
    /// Single server URL — signaling WS and API REST are derived from this.
    pub server_url: Option<String>,
    pub api_key: Option<String>,
    pub display_index: usize,
    /// Where config and settings are stored.
    pub location: crate::config::ConfigLocation,
    /// When set, each incoming connection is sent here for an attended
    /// accept/reject decision instead of being auto-approved. None (CLI agent)
    /// keeps the legacy auto-approve behavior.
    pub approval_tx: Option<tokio::sync::mpsc::Sender<ApprovalRequest>>,
    /// When false the agent does not send host cursor positions to the viewer.
    pub show_remote_cursor: bool,
    /// What this host allows a viewer to do, per permission profile. Read when
    /// a session starts, so a toggle changed in the desktop UI takes effect on
    /// the next connection without restarting the agent and without cutting
    /// the session in progress.
    pub permissions: tokio::sync::watch::Receiver<crate::permissions::Profiles>,
    /// The kind of this run's main password; it selects the profile of whoever
    /// uses it (`permissions::select_profile`). Fixed for the run: signaling
    /// checks viewers against what the agent registered at start, and the
    /// desktop restarts the agent whenever a password changes.
    pub password_kind: crate::permissions::PasswordKind,
    /// A generated password that works beside the main one. `None`: there is
    /// only the main one.
    pub temporary: Option<crate::permissions::Credentials>,
    /// Told whether the server takes a second password at all.
    pub temporary_works: Option<tokio::sync::watch::Sender<bool>>,
    /// `ServiceHelper` additionally publishes `status.json` in the machine dir.
    pub host_mode: HostMode,
    /// Run the auto-update loop and restart into the new binary after a swap.
    /// True for the CLI agent and the Linux service; false for the Windows
    /// session helper (the service owns updates) and the desktop app (the
    /// Tauri updater owns it).
    pub self_update: bool,
    /// The live session: who is on this machine, and what the person at it
    /// decides about them. Shared with the window that shows it.
    pub sessions: std::sync::Arc<session_gate::SessionGate>,
}

impl Default for AgentConfig {
    fn default() -> Self {
        Self {
            registration_tx: None,
            password: std::env::var("PEERDESK_PASSWORD").unwrap_or_else(|_| "changeme".into()),
            server_url: std::env::var("PEERDESK_SERVER").ok(),
            api_key: std::env::var("API_KEY").ok().filter(|s| !s.is_empty()),
            display_index: std::env::var("DISPLAY_INDEX")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            location: crate::config::ConfigLocation::default(),
            approval_tx: None,
            show_remote_cursor: true,
            permissions: crate::permissions::fixed(crate::permissions::Profiles::default()),
            password_kind: crate::permissions::PasswordKind::default(),
            temporary: None,
            temporary_works: None,
            host_mode: HostMode::User,
            self_update: false,
            sessions: Default::default(),
        }
    }
}

/// Everything the agent tells a viewer about a session before the peer
/// connection exists, in the order it is sent.
///
/// Extracted from the Offer handler so the payload is testable: `run_agent`
/// needs a signaling server, a config file and a capture pipeline, and none of
/// that is reachable from a unit test, so building the messages here is the
/// only part that can be pinned. Transposing two of the three capability
/// booleans is silent and would hand the viewer the wrong answers.
///
/// Signaling, not a data channel: this arrives *before* the peer connection is
/// up, so the toolbar is drawn once, correctly, instead of being drawn and then
/// corrected.
fn session_announcements(
    session_mode: crate::mode::SessionMode,
    permissions: crate::permissions::Permissions,
    profile: crate::config::PermissionProfile,
    ctrl_alt_del: bool,
    paused: bool,
) -> Vec<signaling::SignalingMessage> {
    vec![
        signaling::SignalingMessage::SessionMode {
            mode: if session_mode == crate::mode::SessionMode::Gui {
                "gui".to_string()
            } else {
                "terminal".to_string()
            },
        },
        capabilities(permissions, profile, ctrl_alt_del, paused),
    ]
}

/// `paused`: someone here holds the mouse and keyboard back for now.
fn capabilities(
    permissions: crate::permissions::Permissions,
    profile: crate::config::PermissionProfile,
    ctrl_alt_del: bool,
    paused: bool,
) -> signaling::SignalingMessage {
    signaling::SignalingMessage::Capabilities {
        input: permissions.input && !paused,
        file_transfer: permissions.file_transfer,
        terminal: permissions.terminal,
        profile,
        clipboard: permissions.clipboard,
        audio: permissions.audio,
        ctrl_alt_del,
        own_pointer: permissions.input,
        os: Some(std::env::consts::OS.to_string()),
    }
}

/// How long the goodbye gets to leave before the connection closes.
const END_FLUSH: std::time::Duration = std::time::Duration::from_millis(250);

/// Carries out what the person at this machine decides about one session: end
/// it, or hold its mouse and keyboard back. On its own, because the main loop
/// may be waiting for an answer about somebody else.
async fn follow_host(
    peer: std::sync::Weak<webrtc_peer::PeerConnection>,
    gate: std::sync::Arc<session_gate::SessionGate>,
    input: tokio::sync::mpsc::Sender<input::InputEvent>,
    mut told_paused: bool,
    capabilities: impl Fn(bool) -> signaling::SignalingMessage,
) {
    let Some(generation) = peer.upgrade().map(|p| p.generation) else { return };
    let mut visitor = gate.visitor();
    // Whatever was decided before this task got to run.
    visitor.mark_changed();
    let mut end = gate.end_requests();
    loop {
        tokio::select! {
            asked = async { end.wait_for(|g| *g == generation).await.is_ok() } => {
                if !asked {
                    return;
                }
                let Some(peer) = peer.upgrade() else { return };
                let idle = gate.ended_for_idleness();
                info!(idle, "the session was ended at this machine");
                peer.tell_viewer(signaling::SignalingMessage::SessionEnded { idle }).await;
                tokio::time::sleep(END_FLUSH).await;
                if let Err(e) = peer.close().await {
                    tracing::warn!("closing the ended session: {e:#}");
                }
                return;
            }
            changed = visitor.changed() => {
                if changed.is_err() {
                    return;
                }
                let paused = visitor.borrow_and_update().as_ref().map(|v| v.paused);
                let Some(peer) = peer.upgrade() else { return };
                let Some(paused) = paused.filter(|p| *p != told_paused) else { continue };
                told_paused = paused;
                info!("mouse and keyboard {}", if paused { "taken back" } else { "given to the viewer" });
                if paused {
                    // Twice: an event read just before the pause may still be
                    // on its way in, and a key it holds would stay held.
                    let _ = input.send(input::InputEvent::ReleaseAll).await;
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    let _ = input.send(input::InputEvent::ReleaseAll).await;
                }
                peer.tell_viewer(capabilities(paused)).await;
            }
        }
    }
}

/// Whether a viewer's Ctrl+Alt+Delete does anything on this host. Windows
/// takes it only from the service, and macOS has no such combination.
fn takes_ctrl_alt_del(host_mode: HostMode) -> bool {
    if cfg!(windows) {
        host_mode == HostMode::ServiceHelper
    } else {
        !cfg!(target_os = "macos")
    }
}

/// The servers that help two machines on different networks find each other,
/// and carry the session when they cannot reach one another. Without the relay
/// such a session connects to nothing: an empty window on the other side.
struct Relay {
    api: Option<(String, String)>,
    servers: Vec<webrtc::ice_transport::ice_server::RTCIceServer>,
    /// When the server last gave them. Its relay password is good for an hour,
    /// and this program runs for weeks.
    since: Option<std::time::Instant>,
}

impl Relay {
    const GOOD_FOR: std::time::Duration = std::time::Duration::from_secs(30 * 60);
    /// Someone is waiting for a picture meanwhile.
    const PATIENCE: std::time::Duration = std::time::Duration::from_secs(5);

    /// A public STUN server until ours answers, and for a host without an
    /// account.
    fn new(url: Option<String>, key: Option<String>) -> Self {
        Self {
            api: url.zip(key),
            servers: vec![webrtc::ice_transport::ice_server::RTCIceServer {
                urls: vec!["stun:stun.l.google.com:19302".to_owned()],
                ..Default::default()
            }],
            since: None,
        }
    }

    fn is_stale(&self) -> bool {
        self.since.is_none_or(|at| at.elapsed() >= Self::GOOD_FOR)
    }

    /// Asks again when what we have is missing or about to run out. If the
    /// server does not answer, what we have stays.
    async fn refresh(&mut self) {
        let Some((url, key)) = self.api.as_ref().filter(|_| self.is_stale()) else { return };
        match tokio::time::timeout(Self::PATIENCE, api_client::fetch_turn_credentials(url, key)).await {
            Ok(Ok(t)) => {
                let servers = relay_servers(t.urls, t.username, t.credential);
                if !servers.is_empty() {
                    info!("Using TURN/STUN ICE config from server");
                    self.servers = servers;
                    self.since = Some(std::time::Instant::now());
                }
            }
            Ok(Err(e)) => tracing::warn!("TURN credentials unavailable: {}", e),
            Err(_) => tracing::warn!("TURN credentials unavailable: the server did not answer in time"),
        }
    }
}

fn relay_servers(
    urls: Vec<String>,
    username: String,
    credential: String,
) -> Vec<webrtc::ice_transport::ice_server::RTCIceServer> {
    use webrtc::ice_transport::{
        ice_credential_type::RTCIceCredentialType, ice_server::RTCIceServer,
    };
    let of = |scheme: &str| urls.iter().filter(|u| u.starts_with(scheme)).cloned().collect::<Vec<_>>();
    let (stun, turn) = (of("stun:"), of("turn:"));
    let mut servers = Vec::new();
    if !stun.is_empty() {
        servers.push(RTCIceServer { urls: stun, ..Default::default() });
    }
    if !turn.is_empty() {
        // credential_type MUST be Password: webrtc-rs rejects a TURN server
        // with the default (Unspecified) one as ErrTurnCredentials.
        servers.push(RTCIceServer {
            urls: turn,
            username,
            credential,
            credential_type: RTCIceCredentialType::Password,
        });
    }
    servers
}

/// Which password the viewer the server just linked used. Someone else may
/// have been let in meanwhile; then, with two passwords, the one that allows
/// less is assumed.
fn password_of(
    admitted: Option<(String, PasswordKind)>,
    viewer_id: &str,
    main: PasswordKind,
    has_temporary: bool,
) -> PasswordKind {
    match admitted {
        Some((id, used)) if id == viewer_id => used,
        _ if has_temporary => PasswordKind::Generated,
        _ => main,
    }
}

/// The profile one session runs under, and what that profile permits.
///
/// Pure, so the per-session selection is testable without a signaling server:
/// the Offer handler passes the host's current profiles and the kind of the
/// password its viewer used, and everything the session does is gated on the
/// result.
fn session_grant(
    profiles: &crate::permissions::Profiles,
    password: crate::permissions::PasswordKind,
) -> (crate::config::PermissionProfile, crate::permissions::Permissions) {
    let profile = crate::permissions::select_profile(password);
    (profile, profiles.get(profile))
}

/// The host's permissions narrowed to what this session can actually serve.
///
/// Clipboard sync needs a clipboard, which only a GUI session has: a terminal
/// session (headless host, or the headless build) has no display to own one.
/// Host audio likewise belongs to a GUI session, and only to a build that can
/// capture it (`audio::SUPPORTED`: Linux and Windows with `gui-capture`).
/// The mouse and keyboard need macOS to allow them (`macos::can_control`).
/// Narrowing here — once, before anything is announced or wired — keeps the
/// announcement, the audio track, the data-channel gate and the workers in
/// agreement.
fn session_permissions(
    session_mode: crate::mode::SessionMode,
    host: crate::permissions::Permissions,
) -> crate::permissions::Permissions {
    narrow_permissions(session_mode, host, crate::audio::SUPPORTED, crate::macos::can_control())
}

/// [`session_permissions`] with the answers of the build and of the system as
/// parameters, so all of them are testable on any build.
fn narrow_permissions(
    session_mode: crate::mode::SessionMode,
    host: crate::permissions::Permissions,
    audio_supported: bool,
    can_control: bool,
) -> crate::permissions::Permissions {
    let gui = session_mode == crate::mode::SessionMode::Gui;
    crate::permissions::Permissions {
        clipboard: host.clipboard && gui,
        audio: host.audio && gui && audio_supported,
        input: host.input && can_control,
        ..host
    }
}

/// Write the public status file and re-open it to Users (the tmp+rename in
/// `write_status` leaves the new file with the dir's SY/BA-only ACL). Status
/// is informational: failures are logged, never fatal.
fn publish_status(
    dir: &std::path::Path,
    cfg: &Config,
    connected: bool,
    visitor: Option<session_gate::Visitor>,
) {
    let status = crate::machine::status_for(cfg, connected, visitor);
    if let Err(e) = crate::machine::write_status(dir, &status) {
        tracing::warn!("failed to write status.json: {}", e);
        return;
    }
    #[cfg(windows)]
    if let Err(e) = crate::winservice::acl::make_status_readable(&dir.join("status.json")) {
        tracing::warn!("failed to make status.json readable: {}", e);
    }
}

/// Aborts the agent's background tokio tasks (signaling, heartbeat, forwarding)
/// when run_agent's future is dropped — e.g. when the Tauri host aborts the
/// agent on restart. Without this the signaling reconnect loop would keep
/// running as an orphan and a second peer connection would corrupt DTLS.
struct AbortOnDrop(Vec<tokio::task::AbortHandle>);
impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        for h in &self.0 {
            h.abort();
        }
    }
}

/// Clears the viewer-session flag when dropped. A peer connection dropped
/// without `close()` never reports Closed, and a stale `true` would hold the
/// updater back for good.
struct SessionFlagReset(std::sync::Arc<session_gate::SessionGate>);
impl Drop for SessionFlagReset {
    fn drop(&mut self) {
        self.0.clear();
    }
}

/// Boot check of a self-updating run, before anything else: count this start
/// of a freshly updated binary, confirm it once it has run
/// [`update::boot::STABLE_AFTER`], or (on the last allowed unconfirmed start)
/// put the previous binary back and start it. Returns the confirm task, if any.
fn confirm_or_roll_back() -> Result<Option<tokio::task::AbortHandle>> {
    use crate::update::boot;
    let Ok(exe) = crate::update::usable_exe(std::env::current_exe()) else {
        return Ok(None);
    };
    boot::remove_bad_image(&exe);
    let version = crate::update::AGENT_VERSION;
    match boot::on_start(&exe, version) {
        boot::Verdict::Settled => Ok(None),
        boot::Verdict::Unconfirmed => {
            let h = tokio::spawn(async move {
                tokio::time::sleep(boot::STABLE_AFTER).await;
                boot::confirm(&exe, version);
            });
            Ok(Some(h.abort_handle()))
        }
        boot::Verdict::RollBack(p) => match boot::roll_back(&exe, &p) {
            Ok(()) => {
                info!("auto-update: rolled back to v{}, restarting", p.from);
                std::thread::sleep(std::time::Duration::from_millis(250));
                Err(crate::update::restart_into_new_binary(&exe))
            }
            Err(e) => {
                tracing::error!("auto-update: rollback failed: {e:#}; staying on v{version}");
                Ok(None)
            }
        },
    }
}

/// Spawn the self-update loop for this run. Resolves to the installed version
/// once a new binary has been swapped in; never resolves when updating is off
/// or impossible here (no server, unusable executable path).
fn spawn_update_loop(
    cfg: &Config,
    policy: tokio::sync::watch::Receiver<crate::update::UpdatePolicy>,
    session_active: std::sync::Arc<session_gate::SessionGate>,
    task_handles: &mut Vec<tokio::task::AbortHandle>,
) -> Option<(std::path::PathBuf, tokio::sync::oneshot::Receiver<String>)> {
    let Some(server_base) = cfg.server_base() else {
        info!("auto-update: no server configured; not updating");
        return None;
    };
    let exe = match crate::update::usable_exe(std::env::current_exe()) {
        Ok(exe) => exe,
        Err(e) => {
            tracing::warn!("auto-update: {e}; not updating");
            return None;
        }
    };
    let (done_tx, done_rx) = tokio::sync::oneshot::channel();
    let stager = crate::update::runner::ReleaseStager {
        server_base,
        exe: exe.clone(),
    };
    let h = tokio::spawn(async move {
        let staged = crate::update::runner::run_update_loop(policy, stager, move || {
            session_active.is_active()
        })
        .await;
        let _ = done_tx.send(staged.version);
    });
    task_handles.push(h.abort_handle());
    Some((exe, done_rx))
}

pub async fn run_agent(agent_cfg: AgentConfig) -> Result<()> {
    let approval_tx = agent_cfg.approval_tx.clone();
    let mut task_handles: Vec<tokio::task::AbortHandle> = Vec::new();
    if agent_cfg.self_update {
        if let Some(h) = confirm_or_roll_back()? {
            task_handles.push(h);
        }
    }
    let config_path = Config::path_for(&agent_cfg.location);
    let mut cfg = Config::load_or_create(
        &config_path,
        &agent_cfg.password,
        agent_cfg.server_url.as_deref(),
        agent_cfg.api_key.as_deref(),
    )?;
    info!("PeerDesk agent — peer_id={}", cfg.peer_id);
    macos::log_access();

    // Service helper: where status.json lives (the machine dir), published
    // now as "not connected" and updated on every signaling transition.
    let status_dir = match (&agent_cfg.host_mode, &agent_cfg.location) {
        (HostMode::ServiceHelper, crate::config::ConfigLocation::Machine(dir)) => Some(dir.clone()),
        (HostMode::ServiceHelper, _) => Some(crate::machine::default_dir()),
        (HostMode::User, _) => None,
    };
    if let Some(dir) = &status_dir {
        publish_status(dir, &cfg, false, None);
    }

    let signaling_url = cfg.signaling_url();
    let api_url = cfg.api_url();
    // A registration token is single-use: redeem it once for a durable api-key,
    // persist that, and use it from here on — the agent needs a lasting
    // credential for TURN/status/reconnect, which a token isn't. Current
    // installs park the token in `pending_token`; configs written by older
    // agents kept it in `api_key` itself, so accept both.
    let pending_token = cfg.pending_token.clone().or_else(|| {
        cfg.api_key
            .as_deref()
            .filter(|k| matches!(api_client::credential_kind(k), api_client::CredentialKind::Token))
            .map(str::to_string)
    });
    if let (Some(url), Some(token)) = (&api_url, pending_token) {
        match api_client::redeem_token(url, &token, &cfg.peer_id).await {
            Ok(resp) => {
                info!("Redeemed registration token — machine_id={}", resp.id);
                cfg.api_key = Some(resp.api_key.clone());
                cfg.pending_token = None;
                if let Err(e) = Config::update(&config_path, |c| {
                    c.api_key = Some(resp.api_key);
                    c.pending_token = None;
                }) {
                    tracing::warn!("Failed to persist api key to config: {}", e);
                }
            }
            Err(e) if cfg.has_durable_api_key() => {
                // The installer was re-run with an already-spent token. The
                // durable key that token bought is still here, so retire the
                // token instead of retrying a redeem that can never succeed.
                tracing::debug!(
                    "Ignoring spent registration token — durable api-key already held ({})",
                    e
                );
                cfg.pending_token = None;
                if let Err(e) = Config::update(&config_path, |c| c.pending_token = None) {
                    tracing::warn!("Failed to clear spent token from config: {}", e);
                }
            }
            Err(e) => {
                // No durable key yet, so the failure may be transient (server
                // down). Keep the token and retry on the next start.
                tracing::warn!("Token redeem failed (non-fatal): {}", e);
            }
        }
    }

    let effective_key = cfg.api_key.clone().or(agent_cfg.api_key);

    // Current update policy: seeded from the config, replaced when the server's
    // heartbeat answer differs. The update loop (self_update only) consumes it.
    let (update_policy_tx, update_policy_rx) = tokio::sync::watch::channel(cfg.update_policy());
    // An installer-chosen policy the server has not stored yet. While set, the
    // heartbeat keeps the local policy, and register is retried until the
    // server returns the machine (and with it, the policy).
    let explicit_pending =
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(cfg.update_policy_explicit));

    if let (Some(url), Some(key)) = (&api_url, &effective_key) {
        match api_client::register_machine(
            url,
            key,
            &cfg.peer_id,
            &cfg.update_policy(),
            cfg.update_policy_explicit,
        )
        .await
        {
            Ok(machine) => {
                if cfg.update_policy_explicit && register_confirms_policy(&machine) {
                    // The server now has the explicit policy; later heartbeats may override it.
                    confirm_explicit_policy(&explicit_pending, &config_path);
                    cfg.update_policy_explicit = false;
                }
                info!(
                    "Registered — machine_id={} status={}",
                    machine.id, machine.approval_status
                );

                report_registration(&agent_cfg.registration_tx, &machine.approval_status);
                if machine.approval_status == "pending" {
                    info!("Waiting for admin approval (polling every 30s)...");
                    println!("⏳ Pending approval — approve this machine in your dashboard.");
                    loop {
                        tokio::time::sleep(tokio::time::Duration::from_secs(30)).await;
                        match api_client::check_approval_status(url, key, &cfg.peer_id).await {
                            Ok(s) if s == "approved" => {
                                report_registration(&agent_cfg.registration_tx, &s);
                                info!("Machine approved — starting agent");
                                println!("✓ Approved!");
                                break;
                            }
                            Ok(s) if s == "denied" => {
                                report_registration(&agent_cfg.registration_tx, &s);
                                return Err(anyhow::anyhow!(
                                    "Machine denied by admin. Contact your administrator."
                                ));
                            }
                            Ok(_) => tracing::debug!("Still pending..."),
                            Err(e) => tracing::warn!("Status poll error (retrying): {}", e),
                        }
                    }
                } else if machine.approval_status == "denied" {
                    return Err(anyhow::anyhow!(
                        "Machine denied. Contact your administrator."
                    ));
                }
            }
            Err(e) => tracing::warn!("API registration failed (non-fatal): {}", e),
        }
        if explicit_pending.load(std::sync::atomic::Ordering::SeqCst) {
            let h = spawn_explicit_policy_retry(
                url.clone(),
                key.clone(),
                cfg.peer_id.clone(),
                cfg.update_policy(),
                explicit_pending.clone(),
                config_path.clone(),
            );
            task_handles.push(h.abort_handle());
        }
    } else {
        info!("Running in standalone mode (no API key)");
    }

    // Heartbeat: keep this machine marked online in the dashboard while the
    // agent runs. Without this the machine registers but stays is_online=false
    // (shown offline even after approval). Sends immediately, then every 30s.
    if let (Some(url), Some(hb_key)) = (api_url.clone(), effective_key.clone()) {
        let hb_peer = cfg.peer_id.clone();
        let hb_cfg_path = config_path.clone();
        let hb_explicit = explicit_pending.clone();
        let hb = tokio::spawn(async move {
            loop {
                match api_client::send_heartbeat(&url, &hb_key, &hb_peer, true).await {
                    Ok(api_client::HeartbeatAnswer::Unknown) => {
                        // Removed from the dashboard while running: register again
                        // now so the machine reappears, instead of at the next restart.
                        let explicit = hb_explicit.load(std::sync::atomic::Ordering::SeqCst);
                        let policy = update_policy_tx.borrow().clone();
                        match api_client::register_machine(&url, &hb_key, &hb_peer, &policy, explicit).await {
                            Ok(m) => {
                                info!(
                                    "Machine was removed on the server; registered again (status={})",
                                    m.approval_status
                                );
                                if explicit && register_confirms_policy(&m) {
                                    confirm_explicit_policy(&hb_explicit, &hb_cfg_path);
                                }
                            }
                            Err(e) => tracing::warn!("Re-register after removal failed: {}", e),
                        }
                    }
                    Ok(api_client::HeartbeatAnswer::Known(server)) => {
                        let pending = hb_explicit.load(std::sync::atomic::Ordering::SeqCst);
                        let current = update_policy_tx.borrow().clone();
                        if let Some(policy) = heartbeat_policy_update(pending, server, &current) {
                            let _ = update_policy_tx.send(policy.clone());
                            // Persist in every mode: the Windows service reads the
                            // policy from the machine config the helper writes.
                            if let Err(e) = config::persist_update_policy(&hb_cfg_path, &policy) {
                                tracing::warn!("Failed to persist update policy: {}", e);
                            }
                        }
                    }
                    Err(e) => tracing::debug!("heartbeat error: {}", e),
                }
                tokio::time::sleep(tokio::time::Duration::from_secs(30)).await;
            }
        });
        task_handles.push(hb.abort_handle());
    }

    info!("Waiting for connections...");

    let mut relay = Relay::new(api_url.clone(), effective_key.clone());
    relay.refresh().await;

    let (quality_tx, quality_rx) =
        tokio::sync::watch::channel(crate::quality::QualitySettings::default());
    let (cursor_tx, _cursor_rx) = tokio::sync::watch::channel((0.5_f32, 0.5_f32));
    // Frames go on a broadcast channel so each new viewer session can subscribe
    // a fresh receiver to its own PeerConnection. Capacity is small (latest
    // frames matter); a lagging encoder just skips.
    let (frame_tx, _) = tokio::sync::broadcast::channel::<std::sync::Arc<capture::FrameData>>(4);
    let (input_tx, input_rx) = tokio::sync::mpsc::channel(100);
    // The peer connection is (re)created per viewer session in the message loop
    // below (on each Offer), so a reconnecting browser gets a fresh DTLS/ICE
    // state instead of a stale one it can't renegotiate.

    // Channel: signaling server → main (Offer, IceCandidate, ViewerJoined, Error)
    let (from_sig_tx, mut from_sig_rx) =
        tokio::sync::mpsc::channel::<signaling::SignalingMessage>(32);

    // Channel: main → signaling server (Answer, outbound ICE from webrtc)
    let (to_sig_tx, to_sig_rx) = tokio::sync::mpsc::channel::<signaling::SignalingMessage>(32);

    // capture::run drives an xcap recorder/screenshot loop whose platform
    // handles are not Send-safe across the shared runtime, so run it on a
    // dedicated OS thread with its own single-threaded tokio runtime.
    let session_mode = crate::mode::detect();
    if agent_cfg.host_mode == HostMode::ServiceHelper {
        info!("session mode: {:?} (service helper)", session_mode);
    }

    let capture_display_index = agent_cfg.display_index;
    let (display_switch_tx, display_switch_rx) = tokio::sync::mpsc::channel::<usize>(4);
    let capture_quality_rx = quality_rx.clone();
    let capture_frame_tx = frame_tx.clone();
    // The service helper runs as LocalSystem: WGC refuses it, capture via GDI.
    let capture_secure_desktop = agent_cfg.host_mode == HostMode::ServiceHelper;
    if session_mode == crate::mode::SessionMode::Gui {
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("capture runtime");
            if let Err(e) = rt.block_on(capture::run(
                capture_frame_tx,
                capture_display_index,
                display_switch_rx,
                capture_quality_rx,
                capture_secure_desktop,
            )) {
                tracing::error!("Capture error: {}", e);
            }
        });
    }

    // Captured-display bounds watch (origin+size of the monitor being viewed),
    // updated on display switch. Shared by the input injector and the cursor
    // reader so both map to the same monitor.
    let (bounds_tx, bounds_rx) =
        tokio::sync::watch::channel(crate::display::resolve(agent_cfg.display_index));

    if session_mode == crate::mode::SessionMode::Gui {
        // Cursor position reader thread (feeds the `cursor` data channel). Skipped
        // when the host disabled the remote cursor.
        if agent_cfg.show_remote_cursor {
            let cursor_tx_reader = cursor_tx.clone();
            let cursor_bounds_rx = bounds_rx.clone();
            let cursor_secure = capture_secure_desktop;
            std::thread::spawn(move || {
                crate::cursor::run(cursor_tx_reader, cursor_bounds_rx, cursor_secure)
            });
        }

        // enigo (input injection) is !Send on macOS, so run on a dedicated OS thread.
        // Whether a session may use it is decided per session (`permissions.input`):
        // the setting can change while this runs.
        let input_secure = capture_secure_desktop;
        let input_gate = std::sync::Arc::clone(&agent_cfg.sessions);
        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("input runtime");
            if let Err(e) = rt.block_on(input::run(input_rx, bounds_rx, input_secure, input_gate)) {
                tracing::warn!("Input error: {}", e);
            }
        });
    }

    // In terminal mode the agent serves a shell over a data channel instead of
    // screen capture/input injection. The shell belongs to the *connection*, not
    // to the agent process, so it is started in the Offer handler below — one
    // process-wide PTY meant a single `exit` left every later viewer with a dead
    // terminal that silently swallowed keystrokes.

    // Host audio is per session, not per process: each PeerConnection that is
    // allowed audio starts its own capture when the viewer's offer asks for
    // it, and stops it when the session ends (see `audio` and `webrtc_peer`).

    let peer_id = cfg.peer_id.clone();
    let permissions_rx = agent_cfg.permissions.clone();
    let host = signaling::Host {
        peer_id,
        password: crate::permissions::Credentials {
            password_hash: cfg.password_hash.clone(),
            hmac_key: cfg.hmac_key.clone().unwrap_or_default(),
        },
        temporary: agent_cfg.temporary.clone(),
        temporary_works: agent_cfg.temporary_works.clone(),
    };
    let sig_url = signaling_url;

    // True while a viewer's peer connection is up (set by every session's
    // PeerConnection). The updater never swaps the binary while it is set.
    let session_active = std::sync::Arc::clone(&agent_cfg.sessions);
    if let Some(dir) = config_path.parent() {
        session_active.keep_history(history::History::new(dir, status_dir.is_some()));
    }
    // The app of a service-hosted machine is another process: it asks through
    // Windows events.
    #[cfg(windows)]
    if agent_cfg.host_mode == HostMode::ServiceHelper {
        winservice::host_events::spawn_listener(std::sync::Arc::clone(&session_active));
    }
    // Whatever way this run ends, no session outlives it.
    let _session_reset = SessionFlagReset(std::sync::Arc::clone(&session_active));

    let update = if agent_cfg.self_update {
        spawn_update_loop(
            &cfg,
            update_policy_rx,
            std::sync::Arc::clone(&session_active),
            &mut task_handles,
        )
    } else {
        drop(update_policy_rx);
        None
    };
    let (update_exe, update_rx) = match update {
        Some((exe, rx)) => (Some(exe), Some(rx)),
        None => (None, None),
    };
    let update_done = async move {
        match update_rx {
            Some(rx) => match rx.await {
                Ok(v) => v,
                Err(_) => std::future::pending().await,
            },
            None => std::future::pending().await,
        }
    };
    tokio::pin!(update_done);
    let mut updated_to: Option<String> = None;

    let final_status = status_dir.clone().map(|dir| (dir, cfg.clone()));
    let connected_tx = if let Some(dir) = status_dir {
        let (tx, mut rx) = tokio::sync::watch::channel(false);
        let status_cfg = cfg.clone();
        let mut visitor = session_active.visitor();
        let h = tokio::spawn(async move {
            let mut up = false;
            loop {
                tokio::select! {
                    changed = rx.changed() => {
                        if changed.is_err() {
                            break;
                        }
                        up = *rx.borrow_and_update();
                        info!("signaling {}", if up { "connected" } else { "disconnected" });
                    }
                    _ = visitor.changed() => {}
                }
                let now = visitor.borrow_and_update().clone();
                publish_status(&dir, &status_cfg, up, now);
            }
            // Signaling ended (its sender is gone): never leave `connected:true`.
            publish_status(&dir, &status_cfg, false, None);
        });
        task_handles.push(h.abort_handle());
        Some(tx)
    } else {
        None
    };

    // Spawn signaling client
    let sig_handle = tokio::spawn(async move {
        if let Err(e) = signaling::run(
            &sig_url,
            host,
            from_sig_tx,
            to_sig_rx,
            connected_tx,
        )
        .await
        {
            tracing::error!("Signaling error: {}", e);
        }
    });
    task_handles.push(sig_handle.abort_handle());

    // The current viewer session's peer connection + the task forwarding its
    // outbound Answer/ICE to signaling. Both are replaced on each new Offer.
    let mut peer: Option<std::sync::Arc<webrtc_peer::PeerConnection>> = None;
    let mut fwd_abort: Option<tokio::task::AbortHandle> = None;
    let mut host_abort: Option<tokio::task::AbortHandle> = None;
    // Which password the one let in last used, and the one a connection now
    // would come from.
    let mut admitted: Option<(String, PasswordKind)> = None;
    let mut visitor_password = agent_cfg.password_kind;
    // This session's shell, in terminal mode. Dropping it ends that shell, so it
    // is replaced on each Offer alongside the peer connection.
    let mut terminal_bridge: Option<crate::terminal::TerminalBridge> = None;

    // When run_agent's future is dropped (host aborts the agent on restart),
    // abort these background tasks so no orphan signaling/peer connection lingers.
    let _abort_guard = AbortOnDrop(task_handles);

    // Main event loop: handle messages from signaling server
    loop {
        let msg = tokio::select! {
            msg = from_sig_rx.recv() => msg,
            version = &mut update_done => {
                updated_to = Some(version);
                break;
            }
        };
        match msg {
            Some(signaling::SignalingMessage::ViewerPending {
                viewer_id,
                remote_ip,
                viewer_name,
                resumes,
                password_kind,
            }) => {
                let used = password_kind.unwrap_or(agent_cfg.password_kind);
                // The viewer's program did not hear that its session was ended
                // here, and is bringing it back.
                if resumes.is_some_and(|id| session_active.was_ended(&id)) {
                    info!("Viewer {viewer_id} resumes a session that was ended here; refused");
                    let _ = to_sig_tx.send(signaling::SignalingMessage::Deny { viewer_id }).await;
                    continue;
                }
                let who = session_gate::Who {
                    remote_ip: remote_ip.clone(),
                    name: viewer_name.clone().filter(|n| !n.trim().is_empty()),
                };
                // Attended approval: ask the host UI to accept/reject. With no
                // approval channel (CLI agent) fall back to auto-approve.
                let decision = if let Some(tx) = &approval_tx {
                    let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
                    let req = ApprovalRequest {
                        viewer_id: viewer_id.clone(),
                        remote_ip: remote_ip.clone(),
                        viewer_name: who.name.clone(),
                        profile: crate::permissions::select_profile(used),
                        reply: reply_tx,
                    };
                    tracing::info!(
                        event = "viewer_connection_request",
                        viewer_id = %viewer_id,
                        remote_ip = %remote_ip,
                        action = "ask_host",
                        "Incoming connection request — waiting for host decision"
                    );
                    if tx.send(req).await.is_ok() {
                        // Deny if the host does not decide within 60s.
                        match tokio::time::timeout(std::time::Duration::from_secs(60), reply_rx)
                            .await
                        {
                            Ok(Ok(decision)) => decision,
                            _ => {
                                tracing::info!("No host decision within 60s — rejecting");
                                Decision::Unanswered
                            }
                        }
                    } else {
                        Decision::Unanswered
                    }
                } else {
                    tracing::info!(viewer_id = %viewer_id, "Auto-approving (no host UI)");
                    Decision::Automatic
                };

                let answer = match decision {
                    Decision::Allow => Ok(LetIn::Asked { watch_only: false }),
                    Decision::WatchOnly => Ok(LetIn::Asked { watch_only: true }),
                    Decision::Automatic => Ok(LetIn::Automatic),
                    Decision::Decline => Err(history::Outcome::Declined),
                    Decision::Unanswered => Err(history::Outcome::Unanswered),
                    Decision::AccessOff => Err(history::Outcome::AccessOff),
                    Decision::ScreenNotAllowed => Err(history::Outcome::ScreenNotAllowed),
                };
                let msg = match answer {
                    Ok(how) => {
                        session_active.let_in(viewer_id.clone(), who, how);
                        admitted = Some((viewer_id.clone(), used));
                        signaling::SignalingMessage::Approve { viewer_id }
                    }
                    Err(outcome) => {
                        session_active.refused(who, outcome);
                        signaling::SignalingMessage::Deny { viewer_id }
                    }
                };
                if let Err(e) = to_sig_tx.send(msg).await {
                    tracing::warn!("Failed to send approval decision: {}", e);
                }
            }
            Some(signaling::SignalingMessage::ViewerJoined { viewer_id }) => {
                info!("Viewer {} joined — waiting for WebRTC offer", viewer_id);
                session_active.joined(&viewer_id);
                visitor_password = password_of(
                    admitted.take(), &viewer_id, agent_cfg.password_kind, agent_cfg.temporary.is_some(),
                );
                if session_mode == crate::mode::SessionMode::Gui {
                    let displays = capture::list_displays();
                    let msg = signaling::SignalingMessage::DisplayList { displays };
                    let _ = to_sig_tx.send(msg).await;
                }
            }
            Some(signaling::SignalingMessage::Offer { sdp }) => {
                if !session_active.may_begin() {
                    tracing::warn!("offer for a session that was ended here; ignored");
                    continue;
                }
                info!("Got offer — creating a fresh peer connection for this session");
                relay.refresh().await;
                // Read the host's permissions ONCE, before anything is announced,
                // started or wired, so every part of this session agrees with
                // itself even if the host flips a toggle while it is being set up.
                // The profile is the one the password they used selects; every
                // gate below (data-channel labels, the shell, the announcement)
                // takes this one value, narrowed to what this session can serve.
                let (session_profile, granted) =
                    session_grant(&permissions_rx.borrow(), visitor_password);
                let session_permissions = session_permissions(session_mode, granted);
                info!(
                    profile = ?session_profile,
                    input = session_permissions.input,
                    file_transfer = session_permissions.file_transfer,
                    terminal = session_permissions.terminal,
                    clipboard = session_permissions.clipboard,
                    audio = session_permissions.audio,
                    "session permissions"
                );
                macos::log_access();
                // Announce the session mode so the viewer renders the right surface
                // (screen vs terminal), and what this host permits so it never
                // draws a control the agent will refuse. Every connection starts with
                // an Offer, a reconnect on the same link included, so this is the
                // point to publish session metadata.
                let ctrl_alt_del = takes_ctrl_alt_del(agent_cfg.host_mode);
                let starts_paused = session_active.starts_paused();
                for msg in session_announcements(
                    session_mode,
                    session_permissions,
                    session_profile,
                    ctrl_alt_del,
                    starts_paused,
                ) {
                    let _ = to_sig_tx.send(msg).await;
                }
                if session_mode == crate::mode::SessionMode::Gui {
                    let displays = capture::list_displays();
                    let _ = to_sig_tx
                        .send(signaling::SignalingMessage::DisplayList { displays })
                        .await;
                }
                // This viewer says for itself whether it has a pointer of its own.
                if session_mode == crate::mode::SessionMode::Gui {
                    let _ = input_tx.try_send(input::InputEvent::OwnPointer(false));
                }
                // Tear down any previous session so a reconnecting viewer doesn't
                // land on a stale PeerConnection (whose DTLS can't renegotiate).
                if let Some(h) = host_abort.take() {
                    h.abort();
                }
                if let Some(old) = peer.take() {
                    let _ = old.close().await;
                    session_active.clear();
                }
                if let Some(h) = fwd_abort.take() {
                    h.abort();
                }
                // Start this connection's shell. Clearing the previous bridge
                // first drops its input senders, which ends the pump thread and
                // hangs up the old shell — so a viewer who typed `exit` and
                // reconnected gets a live terminal instead of the dead one.
                drop(terminal_bridge.take());
                let idle_terminal = || {
                    (
                        tokio::sync::broadcast::channel::<Vec<u8>>(1).0,
                        tokio::sync::mpsc::channel::<crate::terminal::ClientMsg>(1).0,
                    )
                };
                // A denied terminal starts no shell. The label gate already made
                // the shell unreachable, but forking one per Offer on a host that
                // said no is a live process serving a session that will not use
                // it — visible in `ps`, and a surprise for the host who turned
                // the toggle off.
                let (pty_output, pty_input_tx) =
                    if session_mode == crate::mode::SessionMode::Terminal
                        && session_permissions.terminal
                    {
                        match crate::terminal::start_bridge(80, 24) {
                            Ok(bridge) => {
                                let wiring = (bridge.output.clone(), bridge.input.clone());
                                terminal_bridge = Some(bridge);
                                // Record the shell ending. In the signaling log a
                                // viewer that disconnected and a user who typed
                                // `exit` look identical; this tells them apart.
                                if let Some(started) = terminal_bridge.as_ref() {
                                    let mut ended = started.exited.clone();
                                    tokio::spawn(async move {
                                        if ended.wait_for(|done| *done).await.is_ok() {
                                            info!("shell exited — terminal session finished");
                                        }
                                    });
                                }
                                wiring
                            }
                            Err(e) => {
                                tracing::error!("failed to start shell for this session: {}", e);
                                idle_terminal()
                            }
                        }
                    } else {
                        idle_terminal()
                    };
                match webrtc_peer::PeerConnection::new(
                    session_mode,
                    frame_tx.subscribe(),
                    input_tx.clone(),
                    relay.servers.clone(),
                    quality_tx.clone(),
                    cursor_tx.clone(),
                    pty_output,
                    pty_input_tx,
                    session_permissions,
                    agent_cfg.host_mode,
                    std::sync::Arc::clone(&session_active),
                    crate::clipboard::system_backend(),
                    crate::audio::system_capture(),
                )
                .await
                {
                    Ok(mut p) => {
                        // Forward this session's Answer + ICE to the signaling server.
                        if let Some(mut out_rx) = p.from_signaling_rx.take() {
                            let to_sig_fwd = to_sig_tx.clone();
                            let h = tokio::spawn(async move {
                                while let Some(msg) = out_rx.recv().await {
                                    if to_sig_fwd.send(msg).await.is_err() {
                                        break;
                                    }
                                }
                            });
                            fwd_abort = Some(h.abort_handle());
                        }
                        if let Err(e) = p.handle_offer(sdp).await {
                            tracing::error!("handle_offer failed: {}", e);
                        }
                        let p = std::sync::Arc::new(p);
                        let h = tokio::spawn(follow_host(
                            std::sync::Arc::downgrade(&p),
                            std::sync::Arc::clone(&session_active),
                            input_tx.clone(),
                            starts_paused,
                            move |paused| {
                                capabilities(session_permissions, session_profile, ctrl_alt_del, paused)
                            },
                        ));
                        host_abort = Some(h.abort_handle());
                        peer = Some(p);
                    }
                    Err(e) => tracing::error!("PeerConnection::new failed: {}", e),
                }
            }
            Some(signaling::SignalingMessage::IceCandidate { candidate }) => {
                if let Some(p) = &peer {
                    if let Err(e) = p.add_ice_candidate(candidate).await {
                        tracing::warn!("add_ice_candidate failed: {}", e);
                    }
                }
            }
            Some(signaling::SignalingMessage::Error { code }) => {
                tracing::warn!("Signaling error from server: {}", code);
            }
            Some(signaling::SignalingMessage::SwitchDisplay { index }) => {
                // Display switching only applies to GUI capture. In the headless
                // build (Terminal mode) nothing consumes `display_switch_rx`, so an
                // unguarded bounded send would block this signaling loop forever
                // once the channel (capacity 4) fills — stalling ICE/offers/etc.
                if session_mode == crate::mode::SessionMode::Gui {
                    info!("Switching to display {}", index);
                    let _ = display_switch_tx.send(index).await;
                    let _ = bounds_tx.send(crate::display::resolve(index));
                }
            }
            Some(_) => {} // Registered, Answer, etc. — ignore in main loop
            None => {
                info!("Signaling channel closed — shutting down");
                break;
            }
        }
    }

    // The status watcher is aborted with the other tasks when this returns, so
    // publish the final state here too.
    if let Some((dir, status_cfg)) = &final_status {
        publish_status(dir, status_cfg, false, None);
    }
    // The peer (if any) is dropped without close(): clear its session now.
    session_active.clear();

    if let (Some(version), Some(exe)) = (updated_to, update_exe) {
        info!("updated to v{version}, restarting");
        drop(peer);
        // exec keeps no destructors: end this session's shell and forwarder now
        // so no orphaned shell survives into the new process.
        if let Some(h) = fwd_abort.take() {
            h.abort();
        }
        drop(terminal_bridge.take());
        // exit/exec skip destructors: give the non-blocking file logger a
        // moment to write the line above.
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        return Err(crate::update::restart_into_new_binary(&exe));
    }

    Ok(())
}

#[cfg(test)]
mod announcement_tests {
    use super::{session_announcements, session_grant};
    use crate::config::{AppSettings, PermissionProfile, PermissionToggles};
    use crate::mode::SessionMode;
    use crate::permissions::{resolve_profiles, PasswordKind, Permissions};
    use crate::signaling::SignalingMessage;

    const U: PermissionProfile = PermissionProfile::Unattended;

    /// (input, file_transfer, terminal, clipboard, audio)
    fn capabilities_in(msgs: &[SignalingMessage]) -> (bool, bool, bool, bool, bool) {
        for m in msgs {
            if let SignalingMessage::Capabilities {
                input,
                file_transfer,
                terminal,
                clipboard,
                audio,
                ..
            } = m
            {
                return (*input, *file_transfer, *terminal, *clipboard, *audio);
            }
        }
        panic!(
            "no `capabilities` message in the session announcement — the viewer \
             would draw every control and the agent would refuse them in silence"
        );
    }

    fn profile_in(msgs: &[SignalingMessage]) -> PermissionProfile {
        msgs.iter()
            .find_map(|m| match m {
                SignalingMessage::Capabilities { profile, .. } => Some(*profile),
                _ => None,
            })
            .expect("no `capabilities` message")
    }

    #[test]
    fn a_session_gets_what_the_password_its_viewer_used_allows() {
        use PasswordKind::{Generated, Permanent};
        let who = |id: &str, used| Some((id.to_string(), used));
        assert_eq!(super::password_of(who("a", Generated), "a", Permanent, true), Generated);
        assert_eq!(super::password_of(who("a", Permanent), "a", Permanent, true), Permanent);
        // Not the one just let in: never more than the temporary one allows.
        assert_eq!(super::password_of(who("b", Permanent), "a", Permanent, true), Generated);
        assert_eq!(super::password_of(None, "a", Permanent, true), Generated);
        // With one password there is nothing to mix up.
        assert_eq!(super::password_of(None, "a", Permanent, false), Permanent);
    }

    #[test]
    fn relay_credentials_are_asked_for_again_before_they_run_out() {
        let mut relay = super::Relay::new(None, None);
        assert!(relay.is_stale());
        assert_eq!(relay.servers.len(), 1);
        relay.since = Some(std::time::Instant::now());
        assert!(!relay.is_stale());
        relay.since = std::time::Instant::now().checked_sub(super::Relay::GOOD_FOR);
        assert!(relay.is_stale());
    }

    #[test]
    fn the_relay_gets_its_password_and_the_rest_do_not() {
        let urls = ["stun:desk.example.com:3478", "turn:desk.example.com:3478", "turn:desk.example.com:3478?transport=tcp"];
        let s = super::relay_servers(urls.map(String::from).to_vec(), "user".into(), "pw".into());
        assert_eq!(s.len(), 2);
        assert!(s[0].username.is_empty());
        assert_eq!((s[1].urls.len(), s[1].credential.as_str()), (2, "pw"));
        assert!(super::relay_servers(vec![], "user".into(), "pw".into()).is_empty());
    }

    /// A host whose two profiles disagree on every capability, so announcing
    /// the wrong profile's answers is visible on every field.
    fn opposed_profiles() -> crate::permissions::Profiles {
        resolve_profiles(&AppSettings {
            allow_keyboard_mouse: true,
            allow_file_transfer: true,
            allow_terminal: true,
            allow_audio: true,
            attended_permissions: PermissionToggles {
                allow_keyboard_mouse: false,
                allow_clipboard: false,
                allow_file_transfer: false,
                allow_terminal: false,
                allow_audio: false,
            },
            ..AppSettings::default()
        })
    }

    /// What the Offer handler announces for one session of a run that admits
    /// viewers with `password`.
    fn announce(password: PasswordKind) -> Vec<SignalingMessage> {
        let (profile, permissions) = session_grant(&opposed_profiles(), password);
        session_announcements(SessionMode::Gui, permissions, profile, true, false)
    }

    #[test]
    fn a_session_admitted_with_the_generated_password_gets_the_attended_profile() {
        let msgs = announce(PasswordKind::Generated);
        assert_eq!(capabilities_in(&msgs), (false, false, false, false, false));
        assert_eq!(profile_in(&msgs), PermissionProfile::Attended);
    }

    #[test]
    fn a_session_admitted_with_a_permanent_password_gets_the_unattended_profile() {
        let msgs = announce(PasswordKind::Permanent);
        assert_eq!(capabilities_in(&msgs), (true, true, true, true, true));
        assert_eq!(profile_in(&msgs), PermissionProfile::Unattended);
    }

    #[test]
    fn the_grant_follows_the_host_s_current_toggles() {
        // A toggle flipped in the desktop UI between two sessions reaches the
        // next one: the grant is computed from the profiles at Offer time.
        let (tx, rx) = tokio::sync::watch::channel(opposed_profiles());
        let mut changed = opposed_profiles();
        changed.attended.file_transfer = true;
        tx.send(changed).unwrap();
        let (_, p) = session_grant(&rx.borrow(), PasswordKind::Generated);
        assert!(p.file_transfer);
    }

    fn only(
        input: bool,
        file_transfer: bool,
        terminal: bool,
        clipboard: bool,
        audio: bool,
    ) -> Permissions {
        Permissions { input, file_transfer, terminal, clipboard, audio }
    }

    /// Everything on, audio included (the default leaves audio off).
    fn all() -> Permissions {
        only(true, true, true, true, true)
    }

    #[test]
    fn every_session_announces_its_capabilities() {
        // Guards the announcement's existence. Without it the viewer has no way
        // to learn what is on offer: it draws the full toolbar and the agent
        // closes the channels behind it, with no badge and no message.
        let msgs = session_announcements(SessionMode::Gui, Permissions::default(), U, true, false);
        capabilities_in(&msgs);
    }

    #[test]
    fn the_mode_is_announced_before_the_capabilities() {
        // The viewer decides which surface to render from the mode; a
        // capabilities message that arrived first would be applied to a
        // toolbar that does not exist yet.
        let msgs = session_announcements(SessionMode::Gui, Permissions::default(), U, true, false);
        assert!(matches!(msgs[0], SignalingMessage::SessionMode { .. }));
        assert!(matches!(msgs[1], SignalingMessage::Capabilities { .. }));
    }

    #[test]
    fn each_capability_is_announced_under_its_own_name() {
        // Guards against a TRANSPOSITION, which is silent: the viewer gets
        // plausible booleans attached to the wrong capabilities, hides the
        // control the host allowed and offers the one it denied.
        //
        // The booleans cannot all differ, so no single case can catch every
        // swap. One-hot per capability can: swapping any two fields moves the
        // single `true` in at least one of these cases.
        assert_eq!(
            capabilities_in(&session_announcements(SessionMode::Gui, only(true, false, false, false, false), U, true, false)),
            (true, false, false, false, false),
            "input announced as something else"
        );
        assert_eq!(
            capabilities_in(&session_announcements(SessionMode::Gui, only(false, true, false, false, false), U, true, false)),
            (false, true, false, false, false),
            "file transfer announced as something else"
        );
        assert_eq!(
            capabilities_in(&session_announcements(
                SessionMode::Terminal,
                only(false, false, true, false, false),
                U,
                true,
                false,
            )),
            (false, false, true, false, false),
            "the terminal announced as something else"
        );
        assert_eq!(
            capabilities_in(&session_announcements(SessionMode::Gui, only(false, false, false, true, false), U, true, false)),
            (false, false, false, true, false),
            "the clipboard announced as something else"
        );
        assert_eq!(
            capabilities_in(&session_announcements(SessionMode::Gui, only(false, false, false, false, true), U, true, false)),
            (false, false, false, false, true),
            "audio announced as something else"
        );
    }

    #[test]
    fn a_gui_session_keeps_the_hosts_clipboard_permission() {
        let on = super::session_permissions(SessionMode::Gui, Permissions::default());
        assert!(on.clipboard);
        let off = super::session_permissions(SessionMode::Gui, only(true, true, true, false, false));
        assert!(!off.clipboard);
    }

    #[test]
    fn a_terminal_session_never_offers_the_clipboard() {
        // No display, no clipboard: announcing it would draw a control whose
        // worker can only fail.
        let p = super::session_permissions(SessionMode::Terminal, Permissions::default());
        assert!(!p.clipboard);
        assert!(p.input && p.file_transfer && p.terminal, "nothing else is narrowed");
        assert!(!capabilities_in(&session_announcements(SessionMode::Terminal, p, U, true, false)).3);
    }

    #[test]
    fn a_gui_session_on_a_capable_build_keeps_the_hosts_audio_permission() {
        let on = super::narrow_permissions(SessionMode::Gui, all(), true, true);
        assert!(on.audio);
        assert_eq!(on, all(), "nothing else is narrowed");
        let off = super::narrow_permissions(SessionMode::Gui, only(true, true, true, true, false), true, true);
        assert!(!off.audio);
    }

    #[test]
    fn a_terminal_session_never_offers_audio() {
        // No desktop, no speakers to listen to: a terminal host announcing
        // audio would draw a mute button for a track that never comes.
        let p = super::narrow_permissions(SessionMode::Terminal, all(), true, true);
        assert!(!p.audio);
        assert!(!capabilities_in(&session_announcements(SessionMode::Terminal, p, U, true, false)).4);
    }

    #[test]
    fn a_build_that_cannot_capture_audio_never_offers_it() {
        // macOS, or the headless build: the host may have audio switched on,
        // but there is nothing to capture it with.
        let p = super::narrow_permissions(SessionMode::Gui, all(), false, true);
        assert!(!p.audio);
        assert!(p.input && p.file_transfer && p.terminal && p.clipboard, "nothing else is narrowed");
    }

    #[test]
    fn a_system_that_drops_input_never_offers_it() {
        // macOS before someone allows Accessibility: the session would look
        // like full control while nothing typed or clicked arrives.
        let p = super::narrow_permissions(SessionMode::Gui, all(), true, false);
        assert!(!p.input);
        assert!(p.file_transfer && p.terminal && p.clipboard && p.audio, "nothing else is narrowed");
        assert!(!capabilities_in(&session_announcements(SessionMode::Gui, p, U, true, false)).0);
    }

    #[test]
    fn the_viewer_is_told_which_system_this_is() {
        // It decides which keys a Mac's Command stands for.
        let msgs = session_announcements(SessionMode::Gui, all(), U, true, false);
        assert!(matches!(&msgs[1], SignalingMessage::Capabilities { os: Some(os), .. } if os == std::env::consts::OS));
    }

    #[test]
    fn session_permissions_uses_this_build_s_audio_support() {
        let p = super::session_permissions(SessionMode::Gui, all());
        assert_eq!(p.audio, crate::audio::SUPPORTED);
    }

    #[test]
    fn a_fresh_install_announces_no_audio_in_either_profile() {
        // The default is off in both profiles until the host turns it on.
        let profiles = crate::permissions::Profiles::default();
        for password in [PasswordKind::Generated, PasswordKind::Permanent] {
            let (profile, granted) = session_grant(&profiles, password);
            let narrowed = super::narrow_permissions(SessionMode::Gui, granted, true, true);
            let msgs = session_announcements(SessionMode::Gui, narrowed, profile, true, false);
            assert!(!capabilities_in(&msgs).4, "{password:?} announced audio by default");
        }
    }

    #[test]
    fn the_mode_string_is_the_one_the_viewers_switch_on() {
        let gui = session_announcements(SessionMode::Gui, Permissions::default(), U, true, false);
        assert!(
            matches!(&gui[0], SignalingMessage::SessionMode { mode } if mode == "gui"),
            "both viewers compare against the literal \"gui\""
        );
        let term = session_announcements(SessionMode::Terminal, Permissions::default(), U, true, false);
        assert!(
            matches!(&term[0], SignalingMessage::SessionMode { mode } if mode == "terminal"),
            "both viewers compare against the literal \"terminal\""
        );
    }
}

#[cfg(test)]
mod agent_cfg_tests {
    use super::AgentConfig;
    #[test]
    fn default_shows_remote_cursor() {
        assert!(AgentConfig::default().show_remote_cursor);
    }

    #[test]
    fn default_agent_config_permits_what_worked_before() {
        // A config that says nothing about its password (every CLI and
        // service agent) runs its sessions under the unattended profile, which
        // a fresh install leaves fully open.
        let cfg = AgentConfig::default();
        let (profile, p) = super::session_grant(&cfg.permissions.borrow(), cfg.password_kind);
        assert_eq!(profile, crate::config::PermissionProfile::Unattended);
        assert!(p.input);
        assert!(p.file_transfer);
        assert!(p.terminal);
        assert!(p.clipboard);
    }

    #[test]
    fn the_registration_state_reaches_the_window_and_outlives_the_agent() {
        use crate::Registration;
        let (tx, rx) = tokio::sync::watch::channel(Registration::default());
        let tx = Some(tx);
        crate::report_registration(&tx, "pending");
        assert_eq!(*rx.borrow(), Registration::Pending);
        crate::report_registration(&tx, "denied");
        // A rejected agent stops, dropping its end; the window must still know why.
        drop(tx);
        assert_eq!(*rx.borrow(), Registration::Denied);
        crate::report_registration(&None, "approved");
    }

    #[test]
    fn a_pushed_value_is_what_the_next_read_sees() {
        let denied = crate::permissions::Permissions {
            input: false,
            file_transfer: false,
            terminal: false,
            clipboard: false,
            audio: false,
        };
        let (tx, rx) = tokio::sync::watch::channel(crate::permissions::Profiles::default());
        let cfg = AgentConfig { permissions: rx, ..AgentConfig::default() };
        tx.send(crate::permissions::Profiles { attended: denied, unattended: denied }).unwrap();
        assert_eq!(cfg.permissions.borrow().unattended, denied);
        assert_eq!(cfg.permissions.borrow().attended, denied);
    }
}

/// True when a register answer proves the server stored what the agent sent.
/// The 409 path (machine owned elsewhere) returns a placeholder with no id: the
/// server applied nothing, so an explicit policy is still pending.
fn register_confirms_policy(machine: &api_client::MachineOut) -> bool {
    !machine.id.is_empty()
}

/// The policy a heartbeat answer should make current, if any. While an explicit
/// (installer-chosen) policy has not reached the server yet, the server's value
/// is stale and must not overwrite the local one.
fn heartbeat_policy_update(
    explicit_pending: bool,
    server: Option<crate::update::UpdatePolicy>,
    current: &crate::update::UpdatePolicy,
) -> Option<crate::update::UpdatePolicy> {
    if explicit_pending {
        return None;
    }
    server.filter(|p| p != current)
}

/// The server stored the explicit policy: stop treating it as pending.
fn confirm_explicit_policy(
    pending: &std::sync::atomic::AtomicBool,
    config_path: &std::path::Path,
) {
    pending.store(false, std::sync::atomic::Ordering::SeqCst);
    if let Err(e) = config::clear_update_policy_explicit(config_path) {
        tracing::warn!("Failed to clear update_policy_explicit: {}", e);
    }
}

/// Re-register (with backoff) until the server returns the machine, so an
/// explicit policy from a reinstall reaches it even when the first register
/// failed. Only the policy is at stake here; approval was handled at start.
fn spawn_explicit_policy_retry(
    url: String,
    key: String,
    peer_id: String,
    policy: crate::update::UpdatePolicy,
    pending: std::sync::Arc<std::sync::atomic::AtomicBool>,
    config_path: std::path::PathBuf,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut attempt = 0u32;
        while pending.load(std::sync::atomic::Ordering::SeqCst) {
            tokio::time::sleep(register_retry_delay(attempt)).await;
            attempt = attempt.saturating_add(1);
            match api_client::register_machine(&url, &key, &peer_id, &policy, true).await {
                Ok(m) if register_confirms_policy(&m) => {
                    info!("Explicit update policy stored on the server");
                    confirm_explicit_policy(&pending, &config_path);
                }
                Ok(_) => tracing::debug!("register retry: machine not returned; retrying"),
                Err(e) => tracing::debug!("register retry failed: {}", e),
            }
        }
    })
}

/// Delay before register retry number `attempt` (0-based): 30 s doubling, capped at 10 min.
fn register_retry_delay(attempt: u32) -> std::time::Duration {
    let secs = 30u64.saturating_mul(1u64 << attempt.min(16));
    std::time::Duration::from_secs(secs.min(600))
}

#[cfg(test)]
mod explicit_policy_tests {
    use super::*;
    use crate::update::UpdatePolicy;
    use std::time::Duration;

    fn machine(id: &str) -> api_client::MachineOut {
        api_client::MachineOut {
            id: id.into(),
            peer_id: "123456789".into(),
            name: "n".into(),
            approval_status: "approved".into(),
        }
    }

    #[test]
    fn only_a_returned_machine_confirms_the_policy() {
        assert!(register_confirms_policy(&machine("m1")));
        // 409 path: placeholder without an id.
        assert!(!register_confirms_policy(&machine("")));
    }

    #[test]
    fn heartbeat_policy_is_ignored_while_explicit_is_pending() {
        let local = UpdatePolicy { auto_update: false, interval: "24h".into() };
        let server = UpdatePolicy { auto_update: true, interval: "24h".into() };
        assert_eq!(heartbeat_policy_update(true, Some(server.clone()), &local), None);
        assert_eq!(heartbeat_policy_update(false, Some(server.clone()), &local), Some(server));
        // Same value or no policy: nothing to do.
        assert_eq!(heartbeat_policy_update(false, Some(local.clone()), &local), None);
        assert_eq!(heartbeat_policy_update(false, None, &local), None);
    }

    #[test]
    fn register_retry_backs_off_to_ten_minutes() {
        assert_eq!(register_retry_delay(0), Duration::from_secs(30));
        assert_eq!(register_retry_delay(1), Duration::from_secs(60));
        assert_eq!(register_retry_delay(4), Duration::from_secs(480));
        assert_eq!(register_retry_delay(5), Duration::from_secs(600));
        assert_eq!(register_retry_delay(1000), Duration::from_secs(600));
    }
}

#[cfg(test)]
mod session_flag_tests {
    use super::SessionFlagReset;
    use crate::session_gate::SessionGate;
    use std::sync::Arc;

    #[test]
    fn dropping_the_guard_clears_a_stale_session_flag() {
        // A peer dropped without close() never reports Closed: the flag would
        // stay true and block the updater forever.
        let gate = Arc::new(SessionGate::default());
        {
            let _g = SessionFlagReset(Arc::clone(&gate));
            let generation = gate.begin(true);
            gate.connected(generation);
            assert!(gate.is_active());
        }
        assert!(!gate.is_active());
    }

    #[test]
    fn default_agent_config_does_not_self_update() {
        // Only the CLI/systemd entry point opts in; every embedder stays off.
        assert!(!super::AgentConfig::default().self_update);
    }
}
