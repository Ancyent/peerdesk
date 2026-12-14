use clap::Parser;
use peerdesk_agent::config::{apply_update_flags, run_password, AppSettings, Config, ConfigLocation, RunPassword};
use peerdesk_agent::{logging, machine, run_agent, service, AgentConfig, HostMode};

#[derive(Parser, Debug)]
#[command(
    name = "peerdesk-agent",
    about = "PeerDesk remote access agent",
    version = peerdesk_agent::update::AGENT_VERSION
)]
struct Cli {
    /// Base URL of the PeerDesk server (e.g. https://api.example.com).
    /// Signaling WebSocket and REST API are derived from this.
    #[arg(long, env = "PEERDESK_SERVER")]
    server: Option<String>,

    /// Registration token from the PeerDesk web dashboard.
    #[arg(long, env = "API_KEY")]
    api_key: Option<String>,

    /// Password for incoming connections (auto-generated on first run if omitted).
    #[arg(long, env = "PEERDESK_PASSWORD")]
    password: Option<String>,

    /// Log to file instead of stdout. Required when running as a system service.
    #[arg(long)]
    silent: bool,

    /// Store config next to the executable (portable/USB mode).
    #[arg(long)]
    portable: bool,

    /// Print this machine's peer ID and exit.
    #[arg(long)]
    get_id: bool,

    /// Generate a new random password, save it, print it, and exit.
    #[arg(long)]
    reset_password: bool,

    /// Set a password of your choice and exit. It is asked for twice (not
    /// shown) on a terminal, or read from the first line of standard input,
    /// so it never appears on the command line. Restarts the service to
    /// apply it.
    #[arg(long, conflicts_with_all = ["password", "reset_password", "get_id", "install_service", "uninstall_service"])]
    set_password: bool,

    /// Install as a system service (requires root/Administrator).
    #[arg(long)]
    install_service: bool,

    /// Remove the system service (requires root/Administrator).
    #[arg(long)]
    uninstall_service: bool,

    /// Path to a deployment config JSON file.
    /// Format: {"server":"URL","api_key":"pd_xxx","password":"pw"}
    /// Explicit CLI flags take priority over values in this file.
    #[arg(long)]
    config: Option<std::path::PathBuf>,

    /// Use the service's config (%ProgramData%\PeerDesk on Windows,
    /// /root/.config/peerdesk on Linux) for --get-id / --reset-password /
    /// --set-password even
    /// when the service is not installed.
    #[arg(long)]
    machine: bool,

    /// Disable automatic agent updates on this machine.
    #[arg(long)]
    no_auto_update: bool,

    /// Update check interval. units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h
    #[arg(long, value_name = "INTERVAL", value_parser = peerdesk_agent::update::normalize_interval)]
    update_interval: Option<String>,

    /// Run as the Windows service (started by the SCM only).
    #[arg(long, hide = true)]
    service: bool,

    /// Run as the session helper launched by the Windows service.
    #[arg(long, hide = true)]
    session_helper: bool,
}

fn main() -> anyhow::Result<()> {
    let cli = Cli::parse();

    // The SCM dispatcher takes over the main thread, so it must run before any
    // tokio runtime exists.
    if cli.service {
        #[cfg(windows)]
        return peerdesk_agent::winservice::scm::run_dispatcher();
        #[cfg(not(windows))]
        anyhow::bail!("--service is only supported on Windows");
    }
    if cli.session_helper {
        #[cfg(windows)]
        return session_helper();
        #[cfg(not(windows))]
        anyhow::bail!("--session-helper is only supported on Windows");
    }

    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(async_main(cli))
}

/// The host the Windows service launches into the console session as SYSTEM:
/// machine identity, no approval prompt (nobody may be signed in to answer
/// it), permissions from the machine settings, public status file. The
/// service has already secured the machine dir and holds it for its whole
/// run, so this only uses the paths.
#[cfg(windows)]
fn session_helper() -> anyhow::Result<()> {
    if !peerdesk_agent::winservice::is_system() {
        eprintln!(
            "--session-helper is started by the PeerDesk service only (it must run as LocalSystem)"
        );
        std::process::exit(2);
    }
    let dir = machine::default_dir();
    let _guard = logging::init_file_at(&machine::logs_dir(&dir), "helper")?;
    let location = ConfigLocation::Machine(dir);
    let config_path = Config::path_for(&location);
    // The install always writes the config; never create an identity (with an
    // empty password) from here.
    if !config_path.exists() {
        tracing::error!("session helper: {} is missing — reinstall the service", config_path.display());
        anyhow::bail!("machine config {} is missing", config_path.display());
    }
    tracing::info!("session helper started: pid {}", std::process::id());
    // Before any GDI/monitor/input call: work in physical pixels, matching
    // xcap's geometry, on scaled consoles. The helper only (not user mode).
    peerdesk_agent::desktop_switch::enable_per_monitor_dpi_awareness();
    let permissions =
        peerdesk_agent::permissions::for_service_agent(&AppSettings::path_for(&location));
    let result = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(run_agent(AgentConfig {
            // Auth uses the stored hash/HMAC; the config already exists.
            password: String::new(),
            server_url: None,
            api_key: None,
            display_index: 0,
            location,
            approval_tx: None, // unattended: the service host auto-approves
            registration_tx: None,
            show_remote_cursor: true,
            permissions,
            // The service password is set by an administrator and never shown.
            password_kind: peerdesk_agent::permissions::PasswordKind::Permanent,
            temporary: None,
            temporary_works: None,
            host_mode: HostMode::ServiceHelper,
            // The Windows service owns updates (it can restart the helper).
            self_update: false,
            sessions: Default::default(),
        }));
    if let Err(e) = &result {
        tracing::error!("session helper stopped: {e:#}");
    }
    result
}

async fn async_main(cli: Cli) -> anyhow::Result<()> {
    // Load deploy file; CLI flags override it
    let deploy = match &cli.config {
        Some(path) => peerdesk_agent::config::DeployConfig::load(path)
            .map_err(|e| anyhow::anyhow!("--config {}: {}", path.display(), e))?,
        None => peerdesk_agent::config::DeployConfig::default(),
    };

    let effective_server  = cli.server.as_deref().or(deploy.server.as_deref());
    let effective_api_key = cli.api_key.as_deref().or(deploy.api_key.as_deref());
    let generated_pw_storage;
    let effective_password: &str = match cli.password.as_deref()
        .or(deploy.password.as_deref()) {
        Some(pw) => pw,
        None => {
            use rand::distributions::Alphanumeric;
            use rand::Rng;
            generated_pw_storage = rand::thread_rng()
                .sample_iter(&Alphanumeric)
                .take(12)
                .map(char::from)
                .collect::<String>();
            &generated_pw_storage
        }
    };

    // Service management
    if cli.install_service {
        // Windows: the service reads the machine-wide config. Lock the dir down
        // BEFORE migrating, so the copied identity/api_key never sits under an
        // inherited Users-readable ACL.
        #[cfg(windows)]
        let (config_path, had_config, dir_guard) = {
            let dir = machine::default_dir();
            // Creates the dir protected, or adopts an admin-owned one; refuses
            // anything planted. The guard pins the dir (no rename/delete) until
            // the config is written.
            let guard = peerdesk_agent::winservice::acl::secure_machine_dir(&dir)?;
            let config_path = Config::path_for(&ConfigLocation::Machine(dir.clone()));
            // Before the migration: a config copied from the desktop app is
            // still a first install of the machine config.
            // Fail closed: an unreadable path must not look like a first install
            // (that would replace the existing password).
            let had_config = config_path.try_exists()?;
            machine::migrate_from_user(
                &Config::config_path(false),
                &AppSettings::settings_path(false),
                &dir,
            )?;
            (config_path, had_config, guard)
        };
        // Linux: the config the systemd unit reads (its HOME is pinned), not
        // the invoking user's, which differs when sudo keeps HOME.
        #[cfg(target_os = "linux")]
        let config_path = Config::path_for(&ConfigLocation::Machine(machine::default_dir()));
        #[cfg(not(any(windows, target_os = "linux")))]
        let config_path = Config::config_path(cli.portable);
        #[cfg(not(windows))]
        let had_config = config_path.exists();
        // A password is "explicit" when the user (or the installer script) passed
        // --password / PEERDESK_PASSWORD / --config; a bare --install-service uses
        // a freshly generated one, which we must NOT force onto an existing config.
        let has_explicit_pw = cli.password.is_some() || deploy.password.is_some();
        let pw_plan = machine::install_password(had_config, has_explicit_pw);
        // Persist server/key (and create the config) so the service picks them up
        // on start. The Windows service has no other way to get an identity, so
        // there the config is always created.
        let update_flags = cli.no_auto_update || cli.update_interval.is_some();
        let must_create = cfg!(windows)
            || update_flags
            || effective_server.is_some()
            || effective_api_key.is_some()
            || has_explicit_pw;
        if must_create {
            Config::load_or_create(
                &config_path,
                effective_password,
                effective_server,
                effective_api_key,
            )?;
        }
        match pw_plan {
            // An explicitly-provided password is authoritative even for an
            // existing config, so a redeploy can actually change it.
            machine::InstallPassword::Explicit => {
                Config::set_password(&config_path, effective_password)?
            }
            // New config, or one just migrated from the desktop app (peer ID
            // and api_key kept): give it a new password and show it once.
            machine::InstallPassword::GenerateAndShow if must_create => {
                Config::set_password(&config_path, effective_password)?;
                // The only place this generated password is ever shown
                // (install.ps1 parses this exact line).
                println!("Password: {effective_password}");
            }
            _ => {}
        }
        if update_flags {
            Config::update(&config_path, |cfg| {
                apply_update_flags(cfg, cli.no_auto_update, cli.update_interval.clone())
            })?;
        }
        // Config written: release the dir before the service takes it over.
        #[cfg(windows)]
        drop(dir_guard);
        service::install_service()?;
        return Ok(());
    }
    let update_flags_given = cli.no_auto_update || cli.update_interval.is_some();
    if cli.uninstall_service {
        if let Some(w) = update_flags_warning(update_flags_given, true, false) {
            eprintln!("Warning: {w}");
        }
        // Reported after the service stopped (its last heartbeat would clear
        // the mark), and for a legacy `--silent` registration too.
        if service::uninstall_service()? {
            report_uninstall().await;
        }
        return Ok(());
    }

    // Logging — _guard must stay alive until main returns to flush file logs
    let _guard = if cli.silent {
        Some(logging::init_file()?)
    } else {
        logging::init_stdout();
        None
    };

    // Config. --get-id / --reset-password / --set-password act on the
    // service's machine-wide config when the service is installed (or
    // --machine is given).
    let one_shot = cli.get_id || cli.reset_password || cli.set_password;
    let location = if one_shot
        && (cli.machine || service::service_state() != service::ServiceState::NotInstalled)
    {
        ConfigLocation::Machine(machine::default_dir())
    } else {
        ConfigLocation::User { portable: cli.portable }
    };
    let config_path = Config::path_for(&location);
    if let Some(w) = update_flags_warning(
        update_flags_given,
        false,
        matches!(location, ConfigLocation::Machine(_)),
    ) {
        eprintln!("Warning: {w}");
    }
    // An existing config keeps its password unless one is given: never show
    // (or derive the HMAC key from) a freshly generated one that was not stored.
    let run_pw = if one_shot {
        RunPassword::Keep
    } else {
        run_password(
            config_path.try_exists()?,
            cli.password.is_some() || deploy.password.is_some(),
        )
    };
    let config_password: &str = match run_pw {
        RunPassword::Keep => "",
        RunPassword::New | RunPassword::Apply => effective_password,
    };
    let mut cfg = if matches!(location, ConfigLocation::Machine(_)) {
        // Never create the machine config (or its dir) by path: only
        // --install-service and the service do, after securing the dir.
        load_machine_config(&config_path)?
    } else {
        Config::load_or_create(
            &config_path,
            config_password,
            effective_server,
            effective_api_key,
        )?
    };
    if run_pw == RunPassword::Apply {
        Config::set_password(&config_path, effective_password)?;
    }
    // Update flags land in the user config of a plain run (the machine config
    // is written by --install-service only).
    if (cli.no_auto_update || cli.update_interval.is_some())
        && matches!(location, ConfigLocation::User { .. })
    {
        // Re-read under the lock: saving the `cfg` loaded above would undo a
        // password just set by --password.
        cfg = Config::update(&config_path, |c| {
            apply_update_flags(c, cli.no_auto_update, cli.update_interval.clone())
        })?;
    }

    // One-shot commands
    if cli.get_id {
        println!("{}", cfg.peer_id);
        return Ok(());
    }

    if cli.reset_password {
        use rand::distributions::Alphanumeric;
        use rand::Rng;
        let new_pw: String = rand::thread_rng()
            .sample_iter(&Alphanumeric)
            .take(12)
            .map(char::from)
            .collect();
        Config::set_password(&config_path, &new_pw)?;
        println!("New password: {new_pw}");
        println!("Peer ID:      {}", cfg.peer_id);
        restart_service_for_password(&location)?;
        return Ok(());
    }

    if cli.set_password {
        // Asked for only now: a config this run may not write (not elevated)
        // has already failed above, before anything was typed.
        let new_pw = peerdesk_agent::password::read_new_password()?;
        Config::set_password(&config_path, &new_pw)?;
        println!("Password changed. The previous password no longer works.");
        println!("Peer ID: {}", cfg.peer_id);
        restart_service_for_password(&location)?;
        return Ok(());
    }

    // Print connection info — user needs these to connect from the viewer
    if !cli.silent {
        println!("┌─────────────────────────────────┐");
        println!("│  Peer ID : {:>21} │", cfg.peer_id);
        match run_pw {
            RunPassword::Keep => {
                println!("│  Password: {:>21} │", "(unchanged)");
                println!("└─────────────────────────────────┘");
                println!("The password set earlier still applies. Forgot it? Run with --reset-password.");
            }
            RunPassword::New | RunPassword::Apply => {
                println!("│  Password: {:>21} │", effective_password);
                println!("└─────────────────────────────────┘");
            }
        }
    }
    tracing::info!("peer_id={} — ready for connections", cfg.peer_id);

    // The service agent has no UI, but it has the same settings file the
    // desktop writes — read it rather than assuming. The rules (and the
    // missing-file fallback) live in `permissions::for_service_agent`, where
    // they are tested against a real file; this binary has no test harness.
    let permissions = peerdesk_agent::permissions::for_service_agent(
        &AppSettings::path_for(&location),
    );

    // Run agent
    run_agent(AgentConfig {
        password: config_password.to_string(),
        server_url: effective_server.map(str::to_string).or(cfg.server_url),
        api_key: effective_api_key.map(str::to_string).or(cfg.api_key),
        display_index: 0,
        location,
        approval_tx: None, // CLI agent auto-approves (no UI)
        registration_tx: None,
        show_remote_cursor: true,
        permissions,
        // Nobody is at a CLI host to hand a password out or to be asked: its
        // sessions always use the unattended profile.
        password_kind: peerdesk_agent::permissions::PasswordKind::Permanent,
        temporary: None,
        temporary_works: None,
        host_mode: HostMode::User,
        // CLI runs and the Linux service update themselves.
        self_update: true,
        sessions: Default::default(),
    })
    .await
}

/// What to tell the user when `--no-auto-update` / `--update-interval` were
/// given but will not be stored. `uninstall`: `--uninstall-service`;
/// `machine_config`: the run acts on the service's config (`--get-id` /
/// `--reset-password`), which only `--install-service` writes them to.
fn update_flags_warning(flags_given: bool, uninstall: bool, machine_config: bool) -> Option<String> {
    if !flags_given {
        None
    } else if uninstall {
        Some("--no-auto-update / --update-interval have no effect with --uninstall-service".into())
    } else if machine_config {
        Some(
            "--no-auto-update / --update-interval are not applied to the service's config \
             here; reinstall with --install-service to change them, or use the dashboard"
                .into(),
        )
    } else {
        None
    }
}

/// The service's helper reads the password hash at start: after a password
/// change on the machine config, restart a running service so it announces
/// the new one (and the old one stops working).
fn restart_service_for_password(location: &ConfigLocation) -> anyhow::Result<()> {
    if matches!(location, ConfigLocation::Machine(_))
        && service::service_state() == service::ServiceState::Running
    {
        service::restart_service()?;
        println!("Service '{}' restarted to apply the new password.", service::SERVICE_NAME);
    }
    Ok(())
}

/// The machine config for `--get-id` / `--reset-password`. Missing means the
/// service was never installed properly: say how to fix it instead of
/// creating an identity in an unsecured directory.
fn load_machine_config(path: &std::path::Path) -> anyhow::Result<Config> {
    Config::load(path).map_err(|e| {
        let not_found = e
            .chain()
            .find_map(|c| c.downcast_ref::<std::io::Error>())
            .is_some_and(|io| io.kind() == std::io::ErrorKind::NotFound);
        if not_found {
            anyhow::anyhow!(
                "machine config {} missing — {}",
                path.display(),
                if cfg!(windows) { "run install.ps1 as administrator" } else { "run install.sh as root" }
            )
        } else {
            anyhow::anyhow!(
                "cannot read machine config {} ({}): {e:#}",
                path.display(),
                if cfg!(windows) { "run as administrator" } else { "run with sudo" }
            )
        }
    })
}

/// Best effort: tell the server the service is gone so the dashboard lists the
/// machine under Uninstalled. Never fails the uninstall.
async fn report_uninstall() {
    let path = Config::path_for(&ConfigLocation::Machine(machine::default_dir()));
    let Ok(cfg) = Config::load(&path) else { return };
    let (Some(url), Some(key)) = (cfg.api_url(), cfg.api_key.as_deref()) else { return };
    match peerdesk_agent::api_client::report_uninstalled(&url, key, &cfg.peer_id).await {
        Ok(()) => println!("Reported the uninstall to the server."),
        Err(e) => eprintln!("Warning: could not tell the server about the uninstall: {e:#}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_interval_flag_is_validated_with_units_in_the_error() {
        let err = Cli::try_parse_from(["peerdesk-agent", "--update-interval", "4m"]).unwrap_err();
        assert!(err.to_string().contains("units: m (minutes)"), "{err}");
    }

    #[test]
    fn help_states_the_interval_units() {
        use clap::CommandFactory;
        let help = Cli::command().render_help().to_string();
        assert!(help.contains(peerdesk_agent::update::INTERVAL_HELP), "{help}");
    }

    #[test]
    fn update_flags_warning_only_when_they_have_no_effect() {
        // No flags: nothing to say.
        assert_eq!(update_flags_warning(false, false, false), None);
        // Install and plain runs store them.
        assert_eq!(update_flags_warning(true, false, false), None);
        // Uninstall ignores them.
        assert!(update_flags_warning(true, true, false).unwrap().contains("--uninstall-service"));
        // --get-id / --reset-password on the service's config do not change it.
        let w = update_flags_warning(true, false, true).unwrap();
        assert!(w.contains("--install-service"), "{w}");
    }

    #[test]
    fn set_password_takes_no_value() {
        let cli = Cli::try_parse_from(["peerdesk-agent", "--set-password", "--machine"]).unwrap();
        assert!(cli.set_password && cli.machine);
        // The password is never an argument of --set-password.
        assert!(Cli::try_parse_from(["peerdesk-agent", "--set-password=secret123"]).is_err());
    }

    #[test]
    fn set_password_refuses_other_password_actions() {
        for other in ["--password=secret123", "--reset-password", "--get-id", "--install-service"] {
            let err = Cli::try_parse_from(["peerdesk-agent", "--set-password", other]).unwrap_err();
            assert_eq!(err.kind(), clap::error::ErrorKind::ArgumentConflict, "{other}");
        }
    }

    #[test]
    fn update_flags_parse_and_canonicalize() {
        let cli = Cli::try_parse_from([
            "peerdesk-agent",
            "--no-auto-update",
            "--update-interval",
            "007D",
        ])
        .unwrap();
        assert!(cli.no_auto_update);
        assert_eq!(cli.update_interval.as_deref(), Some("7d"));
    }
}
