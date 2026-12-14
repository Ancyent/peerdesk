use anyhow::Result;
use hmac::{Hmac, Mac};
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::path::{Path, PathBuf};

pub fn derive_hmac_key(password: &str) -> String {
    type HmacSha256 = Hmac<Sha256>;
    let mut mac = HmacSha256::new_from_slice(b"peerdesk-v1")
        .expect("HMAC accepts any key size");
    mac.update(password.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Deployment config file — loaded via --config=path, overridden by CLI flags.
#[derive(Debug, serde::Deserialize, Default)]
pub struct DeployConfig {
    pub server: Option<String>,
    pub api_key: Option<String>,
    pub password: Option<String>,
}

impl DeployConfig {
    pub fn load(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }
}

/// Where the agent's config and settings live.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigLocation {
    /// Per-user config dir, or next to the executable when `portable`.
    User { portable: bool },
    /// Machine-wide directory (e.g. `%ProgramData%\PeerDesk`).
    Machine(PathBuf),
}

impl Default for ConfigLocation {
    fn default() -> Self {
        ConfigLocation::User { portable: false }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Config {
    pub peer_id: String,
    pub password_hash: String,
    /// Base URL of the PeerDesk server, e.g. "https://api.example.com".
    /// Signaling WebSocket and REST API URLs are derived from this.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
    /// Durable `pd_`-prefixed credential used for every authenticated API call.
    /// Earned by redeeming a registration token; never overwritten by one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    /// A single-use registration token still awaiting redemption. Parked here
    /// rather than in `api_key` so that re-running the installer with an already
    /// spent token cannot destroy the durable key an earlier redeem earned.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_token: Option<String>,
    /// HMAC key derived from the password; sent to signaling server at registration.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hmac_key: Option<String>,
    /// Whether the agent updates itself. `None` means the default (on).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_update: Option<bool>,
    /// How often to check for updates, in canonical form (e.g. "24h").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update_check_interval: Option<String>,
    /// True once the update settings were chosen explicitly (CLI flags), so the
    /// server must not overwrite them with its own policy.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub update_policy_explicit: bool,
}

impl Config {
    /// Canonical server root: trailing slash and a trailing "/api" removed,
    /// so the user may enter either "https://host" or "https://host/api".
    pub fn server_base(&self) -> Option<String> {
        self.server_url.as_deref().map(|u| {
            let b = u.trim_end_matches('/');
            b.strip_suffix("/api")
                .unwrap_or(b)
                .trim_end_matches('/')
                .to_string()
        })
    }

    /// WebSocket URL for the signaling server, derived from server_url.
    /// The bundled deployment fronts signaling at `<server>/ws` (nginx).
    pub fn signaling_url(&self) -> String {
        match self.server_base() {
            Some(base) => {
                let ws_base = base
                    .replace("https://", "wss://")
                    .replace("http://", "ws://");
                format!("{}/ws", ws_base)
            }
            None => {
                std::env::var("SIGNALING_URL").unwrap_or_else(|_| "ws://localhost:8001/ws".into())
            }
        }
    }

    /// REST API base URL. The bundled deployment fronts the API at `<server>/api`
    /// (the same nginx that serves `/ws`), so derive `<server>/api`. Without the
    /// prefix the agent's POST /machines/register hits the web SPA and 405s.
    pub fn api_url(&self) -> Option<String> {
        self.server_base().map(|base| format!("{}/api", base))
    }

    /// True when `api_key` holds a durable `pd_` credential rather than an
    /// unredeemed registration token.
    pub fn has_durable_api_key(&self) -> bool {
        self.api_key.as_deref().is_some_and(|k| {
            matches!(
                crate::api_client::credential_kind(k),
                crate::api_client::CredentialKind::ApiKey
            )
        })
    }

    /// The effective update policy: defaults for unset fields, and the default
    /// interval when the stored one is invalid.
    pub fn update_policy(&self) -> crate::update::UpdatePolicy {
        let interval = self
            .update_check_interval
            .as_deref()
            .and_then(|s| crate::update::normalize_interval(s).ok())
            .unwrap_or_else(|| crate::update::DEFAULT_INTERVAL.to_string());
        crate::update::UpdatePolicy {
            auto_update: self.auto_update.unwrap_or(true),
            interval,
        }
    }

    pub fn load(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path)?;
        Ok(serde_json::from_str(&raw)?)
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let content = serde_json::to_string_pretty(self)?;
        write_atomic(path, content.as_bytes())
    }

    /// Returns the config file path.
    /// portable=true  → same directory as the executable (USB/portable mode).
    /// portable=false → user config dir ($XDG_CONFIG_HOME/peerdesk/ on Linux,
    ///                  %APPDATA%\peerdesk\ on Windows).
    pub fn config_path(portable: bool) -> PathBuf {
        if portable {
            std::env::current_exe()
                .unwrap_or_else(|_| PathBuf::from("."))
                .parent()
                .unwrap_or(Path::new("."))
                .join("peerdesk.json")
        } else {
            dirs::config_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join("peerdesk")
                .join("config.json")
        }
    }

    /// Config file path for the given location.
    pub fn path_for(loc: &ConfigLocation) -> PathBuf {
        match loc {
            ConfigLocation::User { portable } => Self::config_path(*portable),
            ConfigLocation::Machine(d) => d.join("config.json"),
        }
    }

    /// Load existing config or create a new one.
    /// `server_url` and `api_key` override saved values when provided.
    pub fn load_or_create(
        path: &Path,
        password: &str,
        server_url: Option<&str>,
        api_key: Option<&str>,
    ) -> Result<Self> {
        // It may rewrite an existing config: same lock as `update`.
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent)?;
        }
        let _lock = lock_config(path)?;
        let mut cfg = match Self::load(path) {
            Ok(existing) => existing,
            Err(e) => {
                let is_not_found = e
                    .chain()
                    .find_map(|cause| cause.downcast_ref::<std::io::Error>())
                    .is_some_and(|io| io.kind() == std::io::ErrorKind::NotFound);
                if !is_not_found {
                    return Err(e);
                }
                Config {
                    peer_id: generate_peer_id(),
                    password_hash: bcrypt::hash(password, bcrypt::DEFAULT_COST)?,
                    server_url: None,
                    api_key: None,
                    pending_token: None,
                    hmac_key: Some(derive_hmac_key(password)),
                    auto_update: None,
                    update_check_interval: None,
                    update_policy_explicit: false,
                }
            }
        };

        if let Some(url) = server_url {
            cfg.server_url = Some(url.to_string());
        }
        // Route the credential by kind. A durable `pd_` key is authoritative and
        // retires any parked token. A single-use registration token is parked in
        // `pending_token` instead of overwriting `api_key`: re-running the
        // installer with the same (already spent) token used to destroy the
        // durable key an earlier redeem had earned, leaving the agent 401-locked
        // out of register, heartbeat and TURN. The token still lands in
        // `api_key` while no durable key exists, because the register/heartbeat
        // paths gate on `api_key` being set and the first redeem replaces it.
        if let Some(cred) = api_key {
            match crate::api_client::credential_kind(cred) {
                crate::api_client::CredentialKind::ApiKey => {
                    cfg.api_key = Some(cred.to_string());
                    cfg.pending_token = None;
                }
                crate::api_client::CredentialKind::Token => {
                    cfg.pending_token = Some(cred.to_string());
                    if !cfg.has_durable_api_key() {
                        cfg.api_key = Some(cred.to_string());
                    }
                }
            }
        }
        // Populate hmac_key if missing (upgrade path for existing configs), but
        // only from the password the config actually holds. Callers pass a
        // freshly generated candidate for the new-config case (the desktop app
        // passes a new one on every start), and an HMAC derived from that
        // would never match what viewers type: they know the bcrypt'd one.
        if cfg.hmac_key.is_none()
            && !password.is_empty()
            && bcrypt::verify(password, &cfg.password_hash).unwrap_or(false)
        {
            cfg.hmac_key = Some(derive_hmac_key(password));
        }

        cfg.save(path)?;
        Ok(cfg)
    }

    /// Authoritatively set the access password on an existing (or new) config,
    /// overwriting `password_hash` + `hmac_key`. Unlike `load_or_create`, which
    /// never rewrites the password of an existing config, this is used when a
    /// password is explicitly provided at deploy time (`--install-service
    /// --password=...`) so a redeploy can actually change the machine's password.
    pub fn set_password(path: &Path, password: &str) -> Result<()> {
        let hash = bcrypt::hash(password, bcrypt::DEFAULT_COST)?;
        let hmac = derive_hmac_key(password);
        Self::update(path, |cfg| {
            cfg.password_hash = hash;
            cfg.hmac_key = Some(hmac);
        })?;
        Ok(())
    }

    /// Load the config, change it and save it while holding an exclusive lock,
    /// so two writers (the heartbeat persisting the policy, a CLI run, a
    /// password reset) never silently undo each other's change. Every
    /// read-modify-write of an existing config goes through here. Returns the
    /// saved config.
    pub fn update(path: &Path, change: impl FnOnce(&mut Config)) -> Result<Config> {
        let _lock = lock_config(path)?;
        let mut cfg = Self::load(path)?;
        change(&mut cfg);
        cfg.save(path)?;
        Ok(cfg)
    }
}

/// Exclusive lock for read-modify-write of the config at `path`: a hidden
/// `.<name>.lock` beside it, never deleted (deleting a lock file reopens the
/// race). Released when the returned file is dropped. Works across processes
/// and between threads of one process (flock / LockFileEx are per handle).
fn lock_config(path: &Path) -> Result<std::fs::File> {
    let dir = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let lock_path = dir.join(format!(".{name}.lock"));
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let f = opts.open(&lock_path)?;
    #[cfg(unix)]
    keep_owner(&f, path, dir);
    f.lock()?;
    Ok(f)
}

/// Unix: give a file we just created the owner of the config it stands in
/// for (or, for a new config, of its directory). Run with sudo against a
/// user's config, a plain create would leave a root-owned 0600 file the
/// user's agent can no longer read. Only root can chown; for anyone else the
/// owners already match, so a failure changes nothing and is ignored.
#[cfg(unix)]
fn keep_owner(f: &std::fs::File, path: &Path, dir: &Path) {
    use std::os::unix::fs::MetadataExt;
    let Ok(want) = std::fs::metadata(path).or_else(|_| std::fs::metadata(dir)) else { return };
    let Ok(have) = f.metadata() else { return };
    if (have.uid(), have.gid()) != (want.uid(), want.gid()) {
        let _ = std::os::unix::fs::fchown(f, Some(want.uid()), Some(want.gid()));
    }
}

/// Write `bytes` to `path` so a reader (or a crash) never sees a partial
/// file: a temp file in the same directory is written, fsynced and renamed
/// over `path`. Unix: the temp file is created 0600. Windows: it inherits the
/// directory's ACL (the machine dir is SYSTEM/Administrators only), as the
/// previous in-place write did for a new file.
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let dir = path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = dir.join(format!(
        ".{name}.{}.{}.tmp",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let result = (|| -> Result<()> {
        let mut f = opts.open(&tmp)?;
        #[cfg(unix)]
        keep_owner(&f, path, dir);
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return result;
    }
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Apply the `--no-auto-update` / `--update-interval` flags. Any flag given
/// marks the policy explicit. The interval is stored in canonical form; an
/// invalid one is ignored (the CLI value_parser already rejects it).
pub fn apply_update_flags(cfg: &mut Config, no_auto_update: bool, interval: Option<String>) {
    if no_auto_update {
        cfg.auto_update = Some(false);
        cfg.update_policy_explicit = true;
    }
    if let Some(i) = interval {
        if let Ok(norm) = crate::update::normalize_interval(&i) {
            cfg.update_check_interval = Some(norm);
            cfg.update_policy_explicit = true;
        }
    }
}

/// Generate a short, simple access password: 8 characters, lowercase letters
/// and digits only — no special characters and no ambiguous look-alikes
/// (0/o, 1/l/i removed) so it is easy to read out and type.
pub fn generate_simple_password() -> String {
    const CHARS: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
    let mut rng = rand::thread_rng();
    (0..8)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

pub fn generate_peer_id() -> String {
    let mut rng = rand::thread_rng();
    (0..9).map(|_| rng.gen_range(0..10).to_string()).collect()
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AccessMode {
    #[default]
    Full,
    ViewOnly,
    NoIncoming,
}

/// Schema stamp written into every settings file this build saves.
///
/// Bumped only when a released default changes in a way that a file already on
/// disk cannot express. `AppSettings::migrate` walks a file from its stamp up
/// to this one.
///
/// - 0 — every file written before permissions were enforced. `save` had no
///   `skip_serializing_if`, so such a file carries an *explicit* value for every
///   field, including the two toggles that governed nothing at the time.
/// - 1 — file transfer and the terminal are enforced, and their stored values
///   are opinions the host actually expressed.
/// - 2 — permission profiles: the flat `allow_*` toggles are the *unattended*
///   profile, and `attended_permissions` holds the *attended* one. A v1 file
///   has no attended profile; `migrate` derives it (see there).
/// - 3 — host audio is enforced (`allow_audio`, in both profiles). Before v3
///   the toggle governed nothing, so a stored value is not an opinion the host
///   expressed; `migrate` turns it off (see there).
pub const SETTINGS_VERSION: u32 = 3;

/// One permission profile: what a viewer may do in a session that uses it.
///
/// Field names match the flat `allow_*` keys on `AppSettings` on purpose, so a
/// permission added to one is added to the other under the same name, and the
/// JSON reads the same in both places.
#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
pub struct PermissionToggles {
    #[serde(default = "default_true")]
    pub allow_keyboard_mouse: bool,
    #[serde(default = "default_true")]
    pub allow_clipboard: bool,
    #[serde(default)]
    pub allow_file_transfer: bool,
    #[serde(default)]
    pub allow_terminal: bool,
    /// The host's system audio, sent to the viewer. Off unless the host turns
    /// it on, in both profiles.
    #[serde(default)]
    pub allow_audio: bool,
}

impl PermissionToggles {
    /// The attended profile a fresh install starts with: the person helping can
    /// see, point and click, and share the clipboard; moving files and opening
    /// a shell need the host to say so first.
    pub const ATTENDED_DEFAULT: PermissionToggles = PermissionToggles {
        allow_keyboard_mouse: true,
        allow_clipboard: true,
        allow_file_transfer: false,
        allow_terminal: false,
        allow_audio: false,
    };

}

impl Default for PermissionToggles {
    fn default() -> Self {
        Self::ATTENDED_DEFAULT
    }
}

/// Which permission profile governs a session. See
/// `permissions::select_profile` for the rule that picks one.
#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PermissionProfile {
    /// Someone at this computer handed out the password shown on its screen —
    /// an ad-hoc support session.
    Attended,
    /// The password is one this computer never shows: the owner's own access.
    Unattended,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AppSettings {
    /// Which schema wrote this file. Absent (`0`) means "written before
    /// enforcement existed" — see `SETTINGS_VERSION` and `migrate`.
    #[serde(default)]
    pub settings_version: u32,
    #[serde(default)]
    pub access_mode: AccessMode,
    #[serde(default = "default_true")]
    pub show_approval_dialog: bool,
    /// The same question for connections with the owner's own password.
    /// Absent until someone decides it: then `show_approval_dialog` speaks for
    /// both, as it did before this existed. See `asks`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask_with_own_password: Option<bool>,
    #[serde(default)]
    pub auto_disconnect_minutes: Option<u32>,
    #[serde(default)]
    pub lock_screen_after_session: bool,
    #[serde(default = "default_true")]
    pub allow_keyboard_mouse: bool,
    #[serde(default = "default_true")]
    pub allow_clipboard: bool,
    // `default_true`, not `default`: a settings file written before permissions
    // were enforced has no opinion on these, and the honest reading of "no
    // opinion" is the behaviour that file was running with — permitted.
    //
    // That covers only ABSENT keys. A pre-enforcement file usually has the key
    // present and `false`, because `save` serialized every field and the old
    // default was `false`; `migrate` is what rescues those.
    #[serde(default = "default_true")]
    pub allow_file_transfer: bool,
    /// Host audio in unattended sessions. `default`, not `default_true`, and
    /// forced off for every file older than v3 (`migrate`): audio is new, and
    /// nothing a host wrote before it was enforced asked for it.
    #[serde(default)]
    pub allow_audio: bool,
    #[serde(default = "default_true")]
    pub allow_terminal: bool,
    #[serde(default)]
    pub allow_remote_restart: bool,
    #[serde(default)]
    pub block_user_input: bool,
    /// The attended profile. The flat `allow_keyboard_mouse`,
    /// `allow_clipboard`, `allow_file_transfer`, `allow_terminal` and
    /// `allow_audio` above are the unattended one: they were the only profile before profiles existed,
    /// and leaving them where they were means an upgrade cannot change what an
    /// unattended session may do, and an older build reading this file still
    /// enforces exactly the same unattended permissions.
    ///
    /// An absent key reads as the attended default; a file from before profiles
    /// existed gets a derived profile instead (`migrate`, v1 → v2).
    #[serde(default)]
    pub attended_permissions: PermissionToggles,
    #[serde(default = "default_quality")]
    pub image_quality: String,
    #[serde(default = "default_codec")]
    pub codec: String,
    #[serde(default = "default_view")]
    pub view_mode: String,
    #[serde(default = "default_true")]
    pub show_remote_cursor: bool,
    #[serde(default = "default_true")]
    pub hardware_acceleration: bool,
    #[serde(default)]
    pub start_on_boot: bool,
    #[serde(default = "default_true")]
    pub minimize_to_tray: bool,
    #[serde(default = "default_true")]
    pub auto_update: bool,
    /// Desktop UI language ("" = unset, resolved from OS locale; "en"/"ro" once
    /// chosen). The agent itself is headless and never sets this; it exists on
    /// the shared struct only so the desktop can persist it via save_settings.
    #[serde(default)]
    pub language: String,
    /// Where the desktop viewer docks its in-session toolbar: "top", "left",
    /// "bottom" or "right". Like `language`, a desktop-only preference that
    /// rides on the shared struct so `save_settings` keeps it; the agent never
    /// reads it. A file written before this field existed loads as "top", the
    /// toolbar's position until then.
    #[serde(default = "default_toolbar_position")]
    pub toolbar_position: String,
    /// The desktop app's small bar on top of everything while someone is
    /// connected. Desktop-only, like `toolbar_position`.
    #[serde(default = "default_true")]
    pub show_host_bar: bool,
    /// For the sessions opened from this desktop app, like the toolbar position.
    #[serde(default)]
    pub open_sessions_full_screen: bool,
    #[serde(default = "default_true")]
    pub play_sound: bool,
    /// Desktop app on a Mac: Command counts as Ctrl on Windows and Linux
    /// machines.
    #[serde(default = "default_true")]
    pub cmd_as_ctrl: bool,
}

fn default_true() -> bool {
    true
}
fn default_quality() -> String {
    "balanced".into()
}
fn default_codec() -> String {
    "auto".into()
}
fn default_view() -> String {
    "fit".into()
}
fn default_toolbar_position() -> String {
    "top".into()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            settings_version: SETTINGS_VERSION,
            access_mode: AccessMode::Full,
            show_approval_dialog: true,
            ask_with_own_password: None,
            auto_disconnect_minutes: None,
            lock_screen_after_session: false,
            allow_keyboard_mouse: true,
            allow_clipboard: true,
            allow_file_transfer: true,
            allow_audio: false,
            allow_terminal: true,
            allow_remote_restart: false,
            block_user_input: false,
            attended_permissions: PermissionToggles::ATTENDED_DEFAULT,
            image_quality: default_quality(),
            codec: default_codec(),
            view_mode: default_view(),
            show_remote_cursor: true,
            hardware_acceleration: true,
            start_on_boot: false,
            minimize_to_tray: true,
            auto_update: true,
            language: String::new(),
            toolbar_position: default_toolbar_position(),
            show_host_bar: true,
            open_sessions_full_screen: false,
            play_sound: true,
            cmd_as_ctrl: true,
        }
    }
}

impl AppSettings {
    /// Whether someone here is asked before a connection of this kind.
    pub fn asks(&self, profile: PermissionProfile) -> bool {
        match profile {
            PermissionProfile::Attended => self.show_approval_dialog,
            PermissionProfile::Unattended => {
                self.ask_with_own_password.unwrap_or(self.show_approval_dialog)
            }
        }
    }

    pub fn load(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path)?;
        let mut settings: Self = serde_json::from_str(&raw)?;
        settings.migrate();
        Ok(settings)
    }

    /// Walk a file from the schema that wrote it up to `SETTINGS_VERSION`.
    ///
    /// **v0 → v1.** Before this release `allow_file_transfer` and
    /// `allow_terminal` defaulted to `false` and gated nothing: file transfer
    /// ran unconditionally and every terminal session got a shell. `save`
    /// serialized every field, so anyone who ever touched the settings screen —
    /// or merely picked a UI language — has an explicit `false` on disk that
    /// they never chose and that never meant anything. Honouring it at the
    /// first upgrade would take file transfer away from that host, and take the
    /// entire session away from a headless one.
    ///
    /// So for v0 files these two keys are treated as opinion-less and forced to
    /// the behaviour the file was actually running with: permitted. Every other
    /// setting in a v0 file *was* enforced and is left exactly as written.
    ///
    /// From v1 on, a stored `false` is a real choice and is obeyed.
    ///
    /// **v1 → v2.** Permission profiles. The flat toggles become the unattended
    /// profile unchanged. The attended profile is new and starts as a copy of
    /// those same toggles, so an upgrade changes nothing for anyone: a host who
    /// used file transfer with the generated password keeps it until they
    /// choose to restrict support sessions. Only a fresh install starts the
    /// attended profile from the restricted `ATTENDED_DEFAULT`.
    ///
    /// **v2 → v3.** Host audio. `allow_audio` existed long before anything
    /// enforced it: the settings screen showed it, older desktop builds let it
    /// be switched on, and `save` wrote whatever it held. A `true` on disk is
    /// therefore not a decision to send this computer's sound to whoever
    /// connects, and audio has not been verified on every kind of host; so an
    /// upgrade starts with audio off in both profiles, exactly like a fresh
    /// install, and only a choice made from v3 on turns it on.
    ///
    /// The same rule covers a downgrade round trip: an older build rewrites
    /// the file with its own, lower stamp (and without the attended audio
    /// switch, which it does not know), so the next upgrade turns audio off
    /// again. Off is the safe side to err on.
    fn migrate(&mut self) {
        if self.settings_version < 1 {
            self.allow_file_transfer = true;
            self.allow_terminal = true;
        }
        if self.settings_version < 2 {
            self.attended_permissions = self.unattended_permissions();
        }
        if self.settings_version < 3 {
            self.allow_audio = false;
            self.attended_permissions.allow_audio = false;
        }
        // Never stamp a file *down*: a newer build's file read by an older one
        // keeps its own version, so the older build cannot re-run a migration
        // the newer build already applied.
        self.settings_version = self.settings_version.max(SETTINGS_VERSION);
    }

    /// The unattended profile, read from the flat toggles that hold it.
    pub fn unattended_permissions(&self) -> PermissionToggles {
        PermissionToggles {
            allow_keyboard_mouse: self.allow_keyboard_mouse,
            allow_clipboard: self.allow_clipboard,
            allow_file_transfer: self.allow_file_transfer,
            allow_terminal: self.allow_terminal,
            allow_audio: self.allow_audio,
        }
    }

    /// The toggles of one profile.
    pub fn profile_permissions(&self, profile: PermissionProfile) -> PermissionToggles {
        match profile {
            PermissionProfile::Attended => self.attended_permissions,
            PermissionProfile::Unattended => self.unattended_permissions(),
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(p) = path.parent() {
            std::fs::create_dir_all(p)?;
        }
        // Stamp at write time rather than trusting the caller. `save_settings`
        // in the desktop deserializes a JSON object sent by the UI, which may
        // not carry the field at all; without this, every save would write a v0
        // file and the next load would migrate the host's deliberate `false`
        // back to `true` forever.
        let mut stamped = self.clone();
        stamped.settings_version = SETTINGS_VERSION;
        std::fs::write(path, serde_json::to_string_pretty(&stamped)?)?;
        Ok(())
    }

    /// Settings file path for the given location.
    pub fn path_for(loc: &ConfigLocation) -> PathBuf {
        match loc {
            ConfigLocation::User { portable } => Self::settings_path(*portable),
            ConfigLocation::Machine(d) => d.join("peerdesk-settings.json"),
        }
    }

    /// Path to settings file — same directory as config.json.
    pub fn settings_path(portable: bool) -> PathBuf {
        Config::config_path(portable)
            .parent()
            .unwrap_or(Path::new("."))
            .join("peerdesk-settings.json")
    }
}

/// What a plain console run of the agent does with the access password.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunPassword {
    /// No config yet: the (given or generated) password is stored and shown.
    New,
    /// Config exists and a password was given: it replaces the stored one.
    Apply,
    /// Config exists, none given: the stored password stays. Only its hash is
    /// on disk, so it cannot be shown; nothing new may be printed in its place.
    Keep,
}

pub fn run_password(config_exists: bool, explicit: bool) -> RunPassword {
    match (config_exists, explicit) {
        (false, _) => RunPassword::New,
        (true, true) => RunPassword::Apply,
        (true, false) => RunPassword::Keep,
    }
}

/// Store a policy received from the server in the config file at `path`.
/// Load-modify-save: only the two policy fields change.
pub fn persist_update_policy(path: &Path, policy: &crate::update::UpdatePolicy) -> Result<()> {
    Config::update(path, |cfg| {
        cfg.auto_update = Some(policy.auto_update);
        cfg.update_check_interval = Some(policy.interval.clone());
    })
    .map(drop)
}

/// The server has seen the explicitly chosen policy: stop sending it as explicit.
pub fn clear_update_policy_explicit(path: &Path) -> Result<()> {
    Config::update(path, |cfg| cfg.update_policy_explicit = false).map(drop)
}

#[cfg(test)]
mod tests {
    #[test]
    fn path_for_machine_uses_dir() {
        let loc = super::ConfigLocation::Machine(std::path::PathBuf::from("/x"));
        assert_eq!(super::Config::path_for(&loc), std::path::PathBuf::from("/x/config.json"));
        assert_eq!(
            super::AppSettings::path_for(&loc),
            std::path::PathBuf::from("/x/peerdesk-settings.json")
        );
    }

    use super::*;

    fn sample_config() -> Config {
        Config {
            peer_id: "123456789".into(),
            password_hash: "$2b$12$abc".into(),
            server_url: None,
            api_key: Some("pd_key".into()),
            pending_token: None,
            hmac_key: None,
            auto_update: Some(false),
            update_check_interval: Some("7d".into()),
            update_policy_explicit: true,
        }
    }

    /// A reader never sees a half-written config: the new content lands as a
    /// new file renamed over the old one (new inode), with no temp file left.
    #[cfg(unix)]
    #[test]
    fn save_replaces_the_file_atomically() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let mut cfg = sample_config();
        cfg.save(&path).unwrap();
        let before = std::fs::metadata(&path).unwrap().ino();
        cfg.peer_id = "987654321".into();
        cfg.save(&path).unwrap();
        let meta = std::fs::metadata(&path).unwrap();
        assert_ne!(meta.ino(), before, "saved in place, not via rename");
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        assert_eq!(Config::load(&path).unwrap().peer_id, "987654321");
        let names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, vec!["config.json".to_string()]);
    }

    /// Concurrent read-modify-writes (heartbeat policy, CLI flags, password
    /// reset) must each see the previous one's result: no lost update.
    #[test]
    fn update_from_many_threads_loses_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let mut cfg = sample_config();
        cfg.server_url = Some(String::new());
        cfg.save(&path).unwrap();
        let threads: Vec<_> = (0..16)
            .map(|_| {
                let path = path.clone();
                std::thread::spawn(move || {
                    for _ in 0..5 {
                        Config::update(&path, |c| {
                            let mut url = c.server_url.take().unwrap_or_default();
                            std::thread::yield_now();
                            url.push('x');
                            c.server_url = Some(url);
                        })
                        .unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(Config::load(&path).unwrap().server_url.unwrap().len(), 16 * 5);
    }

    #[test]
    fn update_keeps_fields_it_does_not_touch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        sample_config().save(&path).unwrap();
        persist_update_policy(
            &path,
            &crate::update::UpdatePolicy { auto_update: false, interval: "7d".into() },
        )
        .unwrap();
        Config::set_password(&path, "pw-123").unwrap();
        let cfg = Config::load(&path).unwrap();
        assert_eq!(cfg.auto_update, Some(false));
        assert_eq!(cfg.update_check_interval.as_deref(), Some("7d"));
        assert_eq!(cfg.api_key.as_deref(), Some("pd_key"));
        assert!(bcrypt::verify("pw-123", &cfg.password_hash).unwrap());
    }

    /// Run as root (sudo) against a user's config, a save must leave the file
    /// owned by that user, or the user's agent can no longer read it (0600).
    #[cfg(unix)]
    #[test]
    fn save_and_update_keep_the_config_owner() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        sample_config().save(&path).unwrap();
        if std::fs::metadata(&path).unwrap().uid() != 0 {
            eprintln!("skipped: chown needs root");
            return;
        }
        std::os::unix::fs::chown(&path, Some(65534), Some(65534)).unwrap();
        sample_config().save(&path).unwrap();
        let m = std::fs::metadata(&path).unwrap();
        assert_eq!((m.uid(), m.gid()), (65534, 65534), "save");
        Config::update(&path, |c| c.peer_id = "111111111".into()).unwrap();
        let m = std::fs::metadata(&path).unwrap();
        assert_eq!((m.uid(), m.gid()), (65534, 65534), "update");
        let lock = std::fs::metadata(dir.path().join(".config.json.lock")).unwrap();
        assert_eq!((lock.uid(), lock.gid()), (65534, 65534), "lock file");
    }

    #[test]
    fn save_creates_missing_parent_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a").join("b").join("config.json");
        sample_config().save(&path).unwrap();
        assert_eq!(Config::load(&path).unwrap().peer_id, "123456789");
    }

    #[test]
    fn generates_9_digit_peer_id() {
        let id = generate_peer_id();
        assert_eq!(id.len(), 9);
        assert!(id.chars().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn config_roundtrips_from_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let cfg = Config {
            peer_id: "123456789".into(),
            password_hash: "$2b$12$abc".into(),
            server_url: Some("https://api.example.com".into()),
            api_key: Some("tok123".into()),
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        };
        cfg.save(&path).unwrap();
        let loaded = Config::load(&path).unwrap();
        assert_eq!(loaded.peer_id, "123456789");
        assert_eq!(
            loaded.server_url.as_deref(),
            Some("https://api.example.com")
        );
        assert_eq!(loaded.api_key.as_deref(), Some("tok123"));
    }

    /// A config written before HMAC keys existed: a bcrypt hash and no key.
    fn pre_hmac_config(path: &Path, real_password: &str) {
        Config {
            peer_id: "123456789".into(),
            password_hash: bcrypt::hash(real_password, 4).unwrap(),
            server_url: None,
            api_key: None,
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        }
        .save(path)
        .unwrap();
    }

    #[test]
    fn a_missing_hmac_key_is_not_derived_from_a_password_the_config_does_not_hold() {
        // The desktop app passes a freshly generated candidate on every start.
        // A key derived from it would never match the password viewers know.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        pre_hmac_config(&path, "the real one");
        let cfg = Config::load_or_create(&path, "fresh-candidate", None, None).unwrap();
        assert_eq!(cfg.hmac_key, None);
        assert_eq!(Config::load(&path).unwrap().hmac_key, None);
    }

    #[test]
    fn a_missing_hmac_key_is_derived_from_the_config_s_own_password() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        pre_hmac_config(&path, "the real one");
        let cfg = Config::load_or_create(&path, "the real one", None, None).unwrap();
        assert_eq!(cfg.hmac_key, Some(derive_hmac_key("the real one")));
    }

    #[test]
    fn set_password_overwrites_existing_config() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        Config::load_or_create(
            &path,
            "first-pw",
            Some("https://api.example.com"),
            Some("tok"),
        )
        .unwrap();
        let before = Config::load(&path).unwrap();
        assert!(bcrypt::verify("first-pw", &before.password_hash).unwrap());

        Config::set_password(&path, "second-pw").unwrap();
        let after = Config::load(&path).unwrap();
        // New password verifies, old one no longer does; server/key/peer_id preserved.
        assert!(bcrypt::verify("second-pw", &after.password_hash).unwrap());
        assert!(!bcrypt::verify("first-pw", &after.password_hash).unwrap());
        assert_eq!(after.hmac_key, Some(derive_hmac_key("second-pw")));
        assert_eq!(after.server_url.as_deref(), Some("https://api.example.com"));
        assert_eq!(after.api_key.as_deref(), Some("tok"));
        assert_eq!(after.peer_id, before.peer_id);
    }

    #[test]
    fn signaling_url_derives_from_https() {
        let cfg = Config {
            peer_id: "x".into(),
            password_hash: "x".into(),
            server_url: Some("https://api.example.com".into()),
            api_key: None,
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        };
        assert_eq!(cfg.signaling_url(), "wss://api.example.com/ws");
    }

    #[test]
    fn signaling_url_derives_from_http() {
        let cfg = Config {
            peer_id: "x".into(),
            password_hash: "x".into(),
            server_url: Some("http://localhost:8001".into()),
            api_key: None,
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        };
        assert_eq!(cfg.signaling_url(), "ws://localhost:8001/ws");
    }

    #[test]
    fn signaling_url_fallback_when_no_server() {
        let cfg = Config {
            peer_id: "x".into(),
            password_hash: "x".into(),
            server_url: None,
            api_key: None,
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        };
        assert_eq!(cfg.signaling_url(), "ws://localhost:8001/ws");
    }

    #[test]
    fn api_url_appends_api_prefix() {
        let cfg = Config {
            peer_id: "x".into(),
            password_hash: "x".into(),
            server_url: Some("https://api.example.com/".into()),
            api_key: None,
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        };
        // nginx fronts the REST API under /api (same host that serves /ws)
        assert_eq!(cfg.api_url(), Some("https://api.example.com/api".to_string()));
        assert_eq!(cfg.signaling_url(), "wss://api.example.com/ws");
    }

    #[test]
    fn urls_normalize_when_server_already_has_api_suffix() {
        let cfg = Config {
            peer_id: "x".into(),
            password_hash: "x".into(),
            server_url: Some("https://host.example.com/api".into()),
            api_key: None,
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        };
        // entering ".../api" must not double the prefix or break signaling
        assert_eq!(cfg.api_url(), Some("https://host.example.com/api".to_string()));
        assert_eq!(cfg.signaling_url(), "wss://host.example.com/ws");
    }

    #[test]
    fn app_settings_defaults_are_sane() {
        let s = AppSettings::default();
        assert_eq!(s.access_mode, AccessMode::Full);
        assert!(s.show_approval_dialog);
        assert!(s.allow_keyboard_mouse);
        assert!(s.allow_clipboard);
        assert!(s.allow_file_transfer);
        assert!(s.allow_terminal);
        assert!(s.minimize_to_tray);
    }

    #[test]
    fn app_settings_roundtrips_to_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        // Deliberately the non-default value: `allow_file_transfer` now
        // defaults to `true`, so asserting `true` here would pass even if
        // save/load dropped the field entirely. `false` proves the
        // round-trip actually carries the value instead of just falling
        // back to the default.
        let s = AppSettings {
            allow_file_transfer: false,
            ..AppSettings::default()
        };
        s.save(&path).unwrap();
        let loaded = AppSettings::load(&path).unwrap();
        assert!(!loaded.allow_file_transfer);
    }

    /// What a pre-enforcement build wrote: every field explicit, both
    /// permission toggles `false` because that was the default then, and no
    /// schema stamp because the field did not exist.
    fn pre_enforcement_settings_file(dir: &Path) -> PathBuf {
        let path = dir.join("peerdesk-settings.json");
        std::fs::write(
            &path,
            r#"{
              "access_mode": "full",
              "show_approval_dialog": true,
              "auto_disconnect_minutes": null,
              "lock_screen_after_session": false,
              "allow_keyboard_mouse": true,
              "allow_clipboard": true,
              "allow_file_transfer": false,
              "allow_audio": false,
              "allow_terminal": false,
              "allow_remote_restart": false,
              "block_user_input": false,
              "image_quality": "balanced",
              "codec": "auto",
              "view_mode": "fit",
              "show_remote_cursor": true,
              "hardware_acceleration": true,
              "start_on_boot": false,
              "minimize_to_tray": true,
              "auto_update": true,
              "language": "ro"
            }"#,
        )
        .unwrap();
        path
    }

    #[test]
    fn a_pre_enforcement_false_is_not_an_opinion_and_does_not_deny() {
        // THE UPGRADE-OUTAGE GUARD, aimed at what a real file looks like.
        // `#[serde(default = "default_true")]` only fires for ABSENT keys, and
        // these keys are present-and-false in every file a pre-enforcement
        // build ever saved — including one written by a host who did nothing
        // but pick a UI language. Nobody chose that `false`; the toggles
        // governed nothing when it was written. Honouring it would take file
        // transfer off every upgraded host and the whole session off a
        // headless one.
        let dir = tempfile::tempdir().unwrap();
        let path = pre_enforcement_settings_file(dir.path());
        let loaded = AppSettings::load(&path).unwrap();
        assert!(
            loaded.allow_file_transfer,
            "a v0 file's `false` predates the gate and must not close it"
        );
        assert!(
            loaded.allow_terminal,
            "a v0 file's `false` predates the gate and must not close it"
        );
    }

    #[test]
    fn a_false_written_by_this_build_is_a_real_choice_and_is_obeyed() {
        // Same two keys, same value — the only difference is the stamp, which
        // says a build that enforced these toggles wrote the file. Now the
        // host meant it.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        let raw = std::fs::read_to_string(pre_enforcement_settings_file(dir.path())).unwrap();
        std::fs::write(
            &path,
            raw.replace('{', &format!("{{\n \"settings_version\": {SETTINGS_VERSION},")),
        )
        .unwrap();
        let loaded = AppSettings::load(&path).unwrap();
        assert!(!loaded.allow_file_transfer);
        assert!(!loaded.allow_terminal);
    }

    #[test]
    fn the_migration_touches_only_the_two_keys_it_is_about() {
        // It is a targeted rescue, not a reset: everything else in a v0 file
        // WAS enforced when it was written and stays exactly as the host left
        // it.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        std::fs::write(
            &path,
            r#"{
              "access_mode": "view_only",
              "show_approval_dialog": false,
              "allow_keyboard_mouse": false,
              "allow_clipboard": false,
              "allow_file_transfer": false,
              "allow_terminal": false,
              "auto_update": false,
              "minimize_to_tray": false,
              "language": "ro"
            }"#,
        )
        .unwrap();
        let loaded = AppSettings::load(&path).unwrap();
        assert_eq!(loaded.access_mode, AccessMode::ViewOnly);
        assert!(!loaded.show_approval_dialog);
        assert!(!loaded.allow_keyboard_mouse);
        assert!(!loaded.allow_clipboard);
        assert!(!loaded.auto_update);
        assert!(!loaded.minimize_to_tray);
        assert_eq!(loaded.language, "ro");
        // ...and only these two moved.
        assert!(loaded.allow_file_transfer);
        assert!(loaded.allow_terminal);
    }

    #[test]
    fn saving_stamps_the_schema_so_the_migration_runs_once() {
        // The desktop's `save_settings` deserializes a JSON object built by the
        // UI, which need not carry `settings_version` at all. If `save` did not
        // stamp, every write would produce a v0 file and the migration would
        // undo the host's deliberate denial on every single load.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        let unstamped = AppSettings {
            settings_version: 0,
            allow_file_transfer: false,
            allow_terminal: false,
            ..AppSettings::default()
        };
        unstamped.save(&path).unwrap();

        let raw = std::fs::read_to_string(&path).unwrap();
        let json: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(json["settings_version"], serde_json::json!(SETTINGS_VERSION));

        let loaded = AppSettings::load(&path).unwrap();
        assert!(!loaded.allow_file_transfer);
        assert!(!loaded.allow_terminal);
    }

    // ── permission profiles (v1 → v2) ───────────────────────────────────────

    /// A file as the last pre-profile build (v1) wrote it, with the four
    /// profile-relevant toggles set as given.
    fn v1_settings_file(dir: &Path, kbd: bool, clip: bool, ft: bool, term: bool) -> PathBuf {
        let path = dir.join("peerdesk-settings.json");
        std::fs::write(
            &path,
            format!(
                r#"{{
                  "settings_version": 1,
                  "access_mode": "full",
                  "allow_keyboard_mouse": {kbd},
                  "allow_clipboard": {clip},
                  "allow_file_transfer": {ft},
                  "allow_terminal": {term},
                  "language": "en"
                }}"#
            ),
        )
        .unwrap();
        path
    }

    #[test]
    fn a_fresh_install_restricts_the_attended_profile_only() {
        let s = AppSettings::default();
        assert_eq!(
            s.attended_permissions,
            PermissionToggles {
                allow_keyboard_mouse: true,
                allow_clipboard: true,
                allow_file_transfer: false,
                allow_terminal: false,
                allow_audio: false,
            }
        );
        // The unattended profile keeps everything that worked before.
        let u = s.unattended_permissions();
        assert!(u.allow_keyboard_mouse && u.allow_clipboard && u.allow_file_transfer && u.allow_terminal);
    }

    #[test]
    fn upgrading_never_changes_what_an_unattended_session_may_do() {
        // THE UPGRADE GUARD for this migration. Every combination of the four
        // toggles, written by a v1 build, must come back as exactly the same
        // unattended profile.
        for bits in 0u8..16 {
            let (kbd, clip, ft, term) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0);
            let dir = tempfile::tempdir().unwrap();
            let loaded = AppSettings::load(&v1_settings_file(dir.path(), kbd, clip, ft, term)).unwrap();
            assert_eq!(
                loaded.profile_permissions(PermissionProfile::Unattended),
                PermissionToggles {
                    allow_keyboard_mouse: kbd,
                    allow_clipboard: clip,
                    allow_file_transfer: ft,
                    allow_terminal: term,
                    allow_audio: false,
                },
                "unattended permissions changed on upgrade for {bits:04b}"
            );
        }
    }

    #[test]
    fn an_upgrade_copies_the_current_toggles_into_the_attended_profile() {
        // Upgrading must not change what any session may do: support sessions
        // keep exactly the permissions they had, in every combination.
        for bits in 0..16u8 {
            let (k, c, f, t) = (bits & 1 != 0, bits & 2 != 0, bits & 4 != 0, bits & 8 != 0);
            let dir = tempfile::tempdir().unwrap();
            let loaded = AppSettings::load(&v1_settings_file(dir.path(), k, c, f, t)).unwrap();
            assert_eq!(
                loaded.attended_permissions,
                PermissionToggles {
                    allow_keyboard_mouse: k,
                    allow_clipboard: c,
                    allow_file_transfer: f,
                    allow_terminal: t,
                    allow_audio: false,
                },
                "bits={bits:04b}"
            );
        }
    }

    #[test]
    fn a_pre_enforcement_file_walks_both_migrations() {
        // v0 → v1 rescues the unattended file transfer and terminal; v1 → v2
        // then copies them into the attended profile, as they were running.
        let dir = tempfile::tempdir().unwrap();
        let loaded = AppSettings::load(&pre_enforcement_settings_file(dir.path())).unwrap();
        assert!(loaded.allow_file_transfer && loaded.allow_terminal);
        assert!(loaded.attended_permissions.allow_file_transfer);
        assert!(loaded.attended_permissions.allow_terminal);
        assert!(loaded.attended_permissions.allow_keyboard_mouse);
    }

    #[test]
    fn an_attended_profile_written_by_this_build_is_obeyed() {
        // Deliberately the non-default values, so a load that ignored the key
        // (or re-ran the derivation) would differ on every field.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        let chosen = PermissionToggles {
            allow_keyboard_mouse: false,
            allow_clipboard: false,
            allow_file_transfer: true,
            allow_terminal: true,
            allow_audio: true,
        };
        let s = AppSettings { attended_permissions: chosen, ..AppSettings::default() };
        s.save(&path).unwrap();
        let loaded = AppSettings::load(&path).unwrap();
        assert_eq!(loaded.attended_permissions, chosen);
        assert_eq!(loaded.profile_permissions(PermissionProfile::Attended), chosen);
    }

    #[test]
    fn the_profiles_are_independent() {
        // Turning a permission off in one profile must not touch the other.
        let s = AppSettings {
            allow_file_transfer: false,
            attended_permissions: PermissionToggles {
                allow_file_transfer: true,
                ..PermissionToggles::ATTENDED_DEFAULT
            },
            ..AppSettings::default()
        };
        assert!(!s.profile_permissions(PermissionProfile::Unattended).allow_file_transfer);
        assert!(s.profile_permissions(PermissionProfile::Attended).allow_file_transfer);
    }

    #[test]
    fn the_attended_profile_is_stored_under_the_flat_key_names() {
        // The desktop UI binds to these names; a rename on one side would
        // silently drop the profile on the next save.
        let json = serde_json::to_value(AppSettings::default()).unwrap();
        let a = &json["attended_permissions"];
        assert_eq!(a["allow_keyboard_mouse"], true);
        assert_eq!(a["allow_clipboard"], true);
        assert_eq!(a["allow_file_transfer"], false);
        assert_eq!(a["allow_terminal"], false);
        assert_eq!(a["allow_audio"], false);
    }

    #[test]
    fn a_profile_with_missing_keys_reads_the_safe_values() {
        // A partial object (a hand edit, or a future UI sending fewer keys)
        // must not open file transfer or the shell by omission.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        std::fs::write(
            &path,
            r#"{ "settings_version": 2, "attended_permissions": { "allow_clipboard": false } }"#,
        )
        .unwrap();
        let loaded = AppSettings::load(&path).unwrap();
        assert!(!loaded.attended_permissions.allow_clipboard);
        assert!(!loaded.attended_permissions.allow_file_transfer);
        assert!(!loaded.attended_permissions.allow_terminal);
        assert!(!loaded.attended_permissions.allow_audio);
    }

    // ── host audio (v2 → v3) ────────────────────────────────────────────────

    /// A file as the last build before audio was enforced (v2) wrote it, with
    /// audio switched on in both profiles: what an older desktop that let the
    /// unenforced toggle be flipped could have left on disk.
    fn v2_settings_file_with_audio_on(dir: &Path) -> PathBuf {
        let path = dir.join("peerdesk-settings.json");
        std::fs::write(
            &path,
            r#"{
              "settings_version": 2,
              "access_mode": "full",
              "allow_keyboard_mouse": false,
              "allow_clipboard": false,
              "allow_file_transfer": true,
              "allow_audio": true,
              "allow_terminal": false,
              "attended_permissions": {
                "allow_keyboard_mouse": true,
                "allow_clipboard": false,
                "allow_file_transfer": true,
                "allow_terminal": true,
                "allow_audio": true
              },
              "language": "ro"
            }"#,
        )
        .unwrap();
        path
    }

    #[test]
    fn a_fresh_install_has_audio_off_in_both_profiles() {
        let s = AppSettings::default();
        assert!(!s.allow_audio);
        assert!(!s.profile_permissions(PermissionProfile::Unattended).allow_audio);
        assert!(!s.profile_permissions(PermissionProfile::Attended).allow_audio);
        assert!(!PermissionToggles::default().allow_audio, "the attended default");
    }

    #[test]
    fn an_upgrade_turns_audio_off_in_both_profiles() {
        // THE AUDIO DEFAULT GUARD. Before v3 nothing enforced `allow_audio`,
        // so a `true` on disk was never a decision to stream this computer's
        // sound. An upgraded host starts with audio off, like a fresh install.
        let dir = tempfile::tempdir().unwrap();
        let loaded = AppSettings::load(&v2_settings_file_with_audio_on(dir.path())).unwrap();
        assert!(!loaded.allow_audio, "unattended audio survived the upgrade");
        assert!(!loaded.attended_permissions.allow_audio, "attended audio survived the upgrade");
        assert_eq!(loaded.settings_version, SETTINGS_VERSION);
    }

    #[test]
    fn the_audio_migration_touches_nothing_else() {
        // Every other toggle in the v2 file is non-default and was enforced
        // when it was written, so it must come through exactly as written.
        let dir = tempfile::tempdir().unwrap();
        let loaded = AppSettings::load(&v2_settings_file_with_audio_on(dir.path())).unwrap();
        assert_eq!(
            loaded.profile_permissions(PermissionProfile::Unattended),
            PermissionToggles {
                allow_keyboard_mouse: false,
                allow_clipboard: false,
                allow_file_transfer: true,
                allow_terminal: false,
                allow_audio: false,
            }
        );
        assert_eq!(
            loaded.attended_permissions,
            PermissionToggles {
                allow_keyboard_mouse: true,
                allow_clipboard: false,
                allow_file_transfer: true,
                allow_terminal: true,
                allow_audio: false,
            }
        );
        assert_eq!(loaded.language, "ro");
    }

    #[test]
    fn older_files_reach_v3_with_audio_off() {
        // v0 and v1 files walk every migration; whatever they said about
        // audio, it ends up off in both profiles (v1 → v2 copies the flat
        // toggle into the attended profile first, v2 → v3 then clears both).
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        for raw in [
            r#"{ "allow_audio": true, "language": "en" }"#,
            r#"{ "settings_version": 1, "allow_audio": true }"#,
        ] {
            std::fs::write(&path, raw).unwrap();
            let loaded = AppSettings::load(&path).unwrap();
            assert!(!loaded.allow_audio, "{raw}");
            assert!(!loaded.attended_permissions.allow_audio, "{raw}");
        }
    }

    #[test]
    fn audio_turned_on_by_this_build_stays_on() {
        // The migration runs once: a choice saved by a build that enforces
        // audio is a real one, in either profile, and survives every reload.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        let s = AppSettings {
            allow_audio: true,
            attended_permissions: PermissionToggles {
                allow_audio: true,
                ..PermissionToggles::ATTENDED_DEFAULT
            },
            ..AppSettings::default()
        };
        s.save(&path).unwrap();
        let once = AppSettings::load(&path).unwrap();
        assert!(once.allow_audio && once.attended_permissions.allow_audio);
        once.save(&path).unwrap();
        let twice = AppSettings::load(&path).unwrap();
        assert!(twice.allow_audio && twice.attended_permissions.allow_audio);
    }

    #[test]
    fn an_older_build_rewriting_the_file_turns_audio_off_again() {
        // A downgrade round trip: a v2 build saves the file with its own
        // stamp. The next v3 load cannot tell that from a file that predates
        // audio, and errs on the side of off.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        let s = AppSettings { allow_audio: true, ..AppSettings::default() };
        s.save(&path).unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        let stamp = format!("\"settings_version\": {SETTINGS_VERSION}");
        assert!(raw.contains(&stamp), "unexpected save format: {raw}");
        std::fs::write(&path, raw.replace(&stamp, "\"settings_version\": 2")).unwrap();
        assert!(!AppSettings::load(&path).unwrap().allow_audio);
    }

    #[test]
    fn toolbar_position_defaults_to_top_for_an_older_file() {
        // Written before the setting existed: the desktop toolbar was always
        // docked to the top, and loading must keep it there.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        std::fs::write(&path, r#"{ "settings_version": 1, "language": "ro" }"#).unwrap();
        let loaded = AppSettings::load(&path).unwrap();
        assert_eq!(loaded.toolbar_position, "top");
        assert_eq!(AppSettings::default().toolbar_position, "top");
    }

    #[test]
    fn toolbar_position_survives_a_save_and_load() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peerdesk-settings.json");
        let s = AppSettings {
            toolbar_position: "right".into(),
            ..AppSettings::default()
        };
        s.save(&path).unwrap();
        assert_eq!(AppSettings::load(&path).unwrap().toolbar_position, "right");
    }

    #[test]
    fn access_mode_serializes_as_snake_case() {
        let s = AppSettings {
            access_mode: AccessMode::ViewOnly,
            ..AppSettings::default()
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("view_only"));
    }

    #[test]
    fn hmac_key_derivation_is_deterministic() {
        let k1 = derive_hmac_key("MyPassword");
        let k2 = derive_hmac_key("MyPassword");
        assert_eq!(k1, k2);
        assert_eq!(k1.len(), 64); // 32 bytes hex
    }

    #[test]
    fn different_passwords_give_different_keys() {
        assert_ne!(derive_hmac_key("password1"), derive_hmac_key("password2"));
    }

    #[test]
    fn hmac_key_never_equals_password() {
        let pw = "MyPassword";
        assert_ne!(derive_hmac_key(pw), pw);
    }

    #[test]
    fn spent_token_does_not_clobber_durable_api_key() {
        // The field bug: install once (token redeems into a durable pd_ key),
        // then re-run the installer with the SAME, now-spent token. Overwriting
        // `api_key` with it 401-locked the agent out of register/heartbeat/TURN.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        Config::load_or_create(&path, "pw", Some("https://s.example"), Some("AB12-CD34")).unwrap();

        // Simulate the successful first redeem persisting the durable key.
        let mut cfg = Config::load(&path).unwrap();
        cfg.api_key = Some("pd_durable_key".into());
        cfg.pending_token = None;
        cfg.save(&path).unwrap();

        // Installer re-run with the spent token.
        Config::load_or_create(&path, "pw", Some("https://s.example"), Some("AB12-CD34")).unwrap();

        let after = Config::load(&path).unwrap();
        assert_eq!(
            after.api_key.as_deref(),
            Some("pd_durable_key"),
            "a spent token must not overwrite the durable api-key"
        );
        assert!(after.has_durable_api_key());
        // The token is still parked so a *fresh* one can re-enroll on next start.
        assert_eq!(after.pending_token.as_deref(), Some("AB12-CD34"));
    }

    #[test]
    fn first_install_parks_token_and_keeps_it_usable() {
        // With no durable key yet, the token stays in `api_key` too: the
        // heartbeat/register gates key off `api_key` being set, and the redeem
        // on first start replaces it with the durable credential.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        Config::load_or_create(&path, "pw", Some("https://s.example"), Some("AB12-CD34")).unwrap();

        let cfg = Config::load(&path).unwrap();
        assert_eq!(cfg.pending_token.as_deref(), Some("AB12-CD34"));
        assert_eq!(cfg.api_key.as_deref(), Some("AB12-CD34"));
        assert!(!cfg.has_durable_api_key());
    }

    #[test]
    fn explicit_durable_key_wins_and_clears_pending_token() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        Config::load_or_create(&path, "pw", Some("https://s.example"), Some("AB12-CD34")).unwrap();

        Config::load_or_create(&path, "pw", None, Some("pd_explicit")).unwrap();

        let after = Config::load(&path).unwrap();
        assert_eq!(after.api_key.as_deref(), Some("pd_explicit"));
        assert_eq!(after.pending_token, None, "a durable key retires the token");
    }

    #[test]
    fn config_without_pending_token_field_still_loads() {
        // Configs written by agents older than this field must keep working.
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(
            &path,
            r#"{"peer_id":"123456789","password_hash":"$2b$12$x","api_key":"pd_old"}"#,
        )
        .unwrap();
        let cfg = Config::load(&path).unwrap();
        assert_eq!(cfg.pending_token, None);
        assert_eq!(cfg.api_key.as_deref(), Some("pd_old"));
    }

    #[test]
    fn deploy_config_loads_from_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("deploy.json");
        std::fs::write(&path, r#"{"server":"https://api.example.com","api_key":"pd_abc123"}"#).unwrap();
        let dc = DeployConfig::load(&path).unwrap();
        assert_eq!(dc.server.as_deref(), Some("https://api.example.com"));
        assert_eq!(dc.api_key.as_deref(), Some("pd_abc123"));
        assert!(dc.password.is_none());
    }

    #[test]
    fn auto_update_defaults_on_and_round_trips() {
        let dir = std::env::temp_dir().join("pd_auto_update_test");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("settings.json");
        assert!(AppSettings::default().auto_update);
        let s = AppSettings { auto_update: false, ..AppSettings::default() };
        s.save(&path).unwrap();
        assert!(!AppSettings::load(&path).unwrap().auto_update);
    }

    #[test]
    fn run_password_never_invents_a_password_for_an_existing_config() {
        assert_eq!(run_password(false, false), RunPassword::New);
        assert_eq!(run_password(false, true), RunPassword::New);
        assert_eq!(run_password(true, true), RunPassword::Apply);
        assert_eq!(run_password(true, false), RunPassword::Keep);
    }

    #[test]
    fn persisting_a_policy_touches_only_the_update_fields() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(
            &path,
            r#"{"peer_id":"123456789","password_hash":"$2b$12$x","update_policy_explicit":false}"#,
        )
        .unwrap();
        let p = crate::update::UpdatePolicy { auto_update: false, interval: "7d".into() };
        persist_update_policy(&path, &p).unwrap();
        let back = Config::load(&path).unwrap();
        assert_eq!(back.peer_id, "123456789");
        assert_eq!(back.password_hash, "$2b$12$x");
        assert_eq!(back.update_policy(), p);
    }

    #[test]
    fn clearing_the_explicit_flag_keeps_the_policy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(
            &path,
            r#"{"peer_id":"123456789","password_hash":"$2b$12$x","auto_update":false,"update_check_interval":"7d","update_policy_explicit":true}"#,
        )
        .unwrap();
        clear_update_policy_explicit(&path).unwrap();
        let back = Config::load(&path).unwrap();
        assert!(!back.update_policy_explicit);
        assert_eq!(back.auto_update, Some(false));
        assert_eq!(back.update_check_interval.as_deref(), Some("7d"));
    }

    #[test]
    fn update_fields_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(
            &path,
            r#"{"peer_id":"123456789","password_hash":"$2b$12$x"}"#,
        )
        .unwrap();
        let mut cfg = Config::load(&path).unwrap();
        apply_update_flags(&mut cfg, true, Some(" 007D ".into()));
        cfg.save(&path).unwrap();
        let back = Config::load(&path).unwrap();
        assert_eq!(back.auto_update, Some(false));
        assert_eq!(back.update_check_interval.as_deref(), Some("7d"));
        assert!(back.update_policy_explicit);
    }

    #[test]
    fn old_config_without_update_fields_gets_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(&path, r#"{"peer_id":"123456789","password_hash":"$2b$12$x"}"#).unwrap();
        let cfg = Config::load(&path).unwrap();
        assert_eq!(
            cfg.update_policy(),
            crate::update::UpdatePolicy { auto_update: true, interval: "24h".into() }
        );
        assert!(!cfg.update_policy_explicit);
        let saved = serde_json::to_string(&cfg).unwrap();
        assert!(!saved.contains("update"), "unset fields are not written: {saved}");
    }

    #[test]
    fn invalid_stored_interval_falls_back_to_default() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        std::fs::write(
            &path,
            r#"{"peer_id":"1","password_hash":"x","update_check_interval":"bogus"}"#,
        )
        .unwrap();
        assert_eq!(Config::load(&path).unwrap().update_policy().interval, "24h");
    }

    #[test]
    fn apply_update_flags_sets_values_and_explicit() {
        let mut cfg = Config {
            peer_id: "1".into(),
            password_hash: "x".into(),
            server_url: None,
            api_key: None,
            pending_token: None,
            hmac_key: None,
            auto_update: None,
            update_check_interval: None,
            update_policy_explicit: false,
        };
        apply_update_flags(&mut cfg, false, None);
        assert!(!cfg.update_policy_explicit, "no flags, nothing explicit");
        apply_update_flags(&mut cfg, true, Some("7d".into()));
        assert_eq!(cfg.auto_update, Some(false));
        assert_eq!(cfg.update_check_interval.as_deref(), Some("7d"));
        assert!(cfg.update_policy_explicit);
    }
}
