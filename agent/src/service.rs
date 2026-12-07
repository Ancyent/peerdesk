use anyhow::{bail, Context, Result};

pub const SERVICE_NAME: &str = "peerdesk-agent";

/// Install peerdesk-agent as a system service.
/// Linux: creates systemd unit, enables and starts it (requires root).
/// Windows: registers via sc.exe and starts it (requires Administrator).
#[allow(unreachable_code)]
pub fn install_service() -> Result<()> {
    let exe = std::env::current_exe().context("cannot determine current executable path")?;
    let exe_str = exe.to_string_lossy().to_string();

    #[cfg(target_os = "linux")]
    return install_systemd(&exe_str);

    #[cfg(target_os = "windows")]
    return install_windows_service(&exe_str);

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    bail!("Service install is only supported on Linux and Windows.")
}

/// Remove the system service. `Ok(true)` when a registration was removed
/// (a legacy `--silent` one included), `Ok(false)` when none was there.
#[allow(unreachable_code)]
pub fn uninstall_service() -> Result<bool> {
    #[cfg(target_os = "linux")]
    return uninstall_systemd();

    #[cfg(target_os = "windows")]
    return uninstall_windows_service();

    #[cfg(not(any(target_os = "linux", target_os = "windows")))]
    bail!("Service uninstall is only supported on Linux and Windows.")
}

/// Installed state of the `peerdesk-agent` system service.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceState {
    NotInstalled,
    Running,
    /// Installed but not running (includes start/stop pending).
    Stopped,
}

/// What the SCM said about the `peerdesk-agent` service, before deciding
/// whether it is the service this build installs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScmQuery {
    /// ERROR_SERVICE_DOES_NOT_EXIST.
    Missing,
    /// ERROR_ACCESS_DENIED opening or querying it: it exists, we may not look.
    AccessDenied,
    /// Any other SCM failure (e.g. a transient connect error): unknown.
    Failed,
    /// Opened and queried: its state and configured command line.
    Found { running: bool, binpath: String },
}

/// True when a service command line runs this build's service entry point
/// (`"...\peerdesk-agent.exe" --service`). Pre-0.6.3 installers registered
/// `"<exe> --silent"`, which never worked as a service (start fails with
/// 1053) and must not be mistaken for an installed service.
pub fn is_current_service_binpath(binpath: &str) -> bool {
    // Only the arguments count, not the (possibly quoted) program path.
    let b = binpath.trim_start();
    let args = match b.strip_prefix('"') {
        Some(rest) => rest.split_once('"').map_or("", |(_, args)| args),
        None => b.split_once(char::is_whitespace).map_or("", |(_, args)| args),
    };
    args.split_whitespace().any(|t| t.trim_matches('"') == "--service")
}

/// Classify an SCM query. A legacy (`--silent`) registration and any SCM
/// failure other than access denied count as not installed, so neither the
/// desktop app nor the CLI defers to a service that cannot be running.
pub fn classify_service(q: &ScmQuery) -> ServiceState {
    match q {
        ScmQuery::Missing | ScmQuery::Failed => ServiceState::NotInstalled,
        // Exists but cannot be inspected: assume it is ours (installed).
        ScmQuery::AccessDenied => ServiceState::Stopped,
        ScmQuery::Found { binpath, .. } if !is_current_service_binpath(binpath) => {
            ServiceState::NotInstalled
        }
        ScmQuery::Found { running: true, .. } => ServiceState::Running,
        ScmQuery::Found { running: false, .. } => ServiceState::Stopped,
    }
}

/// State of the PeerDesk service this build installs: the SCM registration
/// on Windows (see [`classify_service`]), the systemd unit on Linux.
pub fn service_state() -> ServiceState {
    #[cfg(target_os = "windows")]
    {
        classify_service(&query_service())
    }
    #[cfg(target_os = "linux")]
    {
        let unit = std::path::Path::new(SYSTEMD_UNIT_PATH).exists();
        systemd_state(unit, unit && systemd_is_active())
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        ServiceState::NotInstalled
    }
}

/// Only our unit file counts as installed; `is-active` then says whether it runs.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn systemd_state(unit_exists: bool, active: bool) -> ServiceState {
    match (unit_exists, active) {
        (false, _) => ServiceState::NotInstalled,
        (true, true) => ServiceState::Running,
        (true, false) => ServiceState::Stopped,
    }
}

/// Registration state regardless of its command line: install/uninstall must
/// also act on a legacy registration (reconfigure or delete it).
#[cfg(target_os = "windows")]
fn registered_state() -> ServiceState {
    use windows_service::service::ServiceState as S;
    match query_raw_state() {
        Ok(None) => ServiceState::NotInstalled,
        Ok(Some(S::Running)) => ServiceState::Running,
        Ok(Some(_)) => ServiceState::Stopped,
        Err(_) => ServiceState::Stopped,
    }
}

/// The command an administrator runs to set the installed service's
/// password: the service's own binary with `--set-password`, which prompts for
/// the password (it never goes on the command line). Windows reads the
/// binary's path from the service registration and falls back to where
/// install.ps1 puts it; Linux uses where install.sh puts it.
pub fn admin_set_password_command() -> String {
    #[cfg(target_os = "windows")]
    {
        let registered = match query_service() {
            ScmQuery::Found { binpath, .. } => {
                crate::password::program_of_command_line(&binpath).map(str::to_string)
            }
            _ => None,
        };
        let program = registered.unwrap_or_else(|| {
            let base =
                std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
            format!(r"{base}\PeerDesk\peerdesk-agent.exe")
        });
        crate::password::set_password_command(&program, true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        crate::password::set_password_command("/usr/local/bin/peerdesk-agent", false)
    }
}

/// Restart the service so it re-reads the machine config (e.g. after
/// `--reset-password` or `--set-password`).
pub fn restart_service() -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        run_cmd("sc", &["stop", SERVICE_NAME]).ok();
        if !wait_for_stopped(UNINSTALL_STOP_TIMEOUT) {
            bail!("Service '{SERVICE_NAME}' did not stop within {}s", UNINSTALL_STOP_TIMEOUT.as_secs());
        }
        run_cmd("sc", &["start", SERVICE_NAME])?;
        if !wait_for_state(INSTALL_START_TIMEOUT, |s| s == ServiceState::Running) {
            bail!("Service '{SERVICE_NAME}' did not reach RUNNING after restart");
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        run_cmd("systemctl", &["restart", SERVICE_NAME])
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    bail!("Service restart is only supported on Windows and Linux")
}

// ── Linux (systemd) ───────────────────────────────────────────────────────────

/// HOME the systemd unit pins for the service. Its config is therefore
/// `<this>/.config/peerdesk/config.json`, which `machine::default_dir` names.
#[cfg(target_os = "linux")]
pub const LINUX_SERVICE_HOME: &str = "/root";

#[cfg(target_os = "linux")]
const SYSTEMD_UNIT_PATH: &str = "/etc/systemd/system/peerdesk-agent.service";

#[cfg(target_os = "linux")]
pub fn build_systemd_unit(exe_path: &str) -> String {
    format!(
        "[Unit]\n\
         Description=PeerDesk Remote Access Agent\n\
         After=network-online.target\n\
         Wants=network-online.target\n\
         # Never stop restarting: this service is the way into the machine.\n\
         StartLimitIntervalSec=0\n\
         \n\
         [Service]\n\
         Type=simple\n\
         # Pin HOME so the service reads the SAME config the interactive root\n\
         # commands (install, --reset-password) write. Without this the service\n\
         # inherits systemd's HOME (often unset) and dirs::config_dir() resolves\n\
         # to a different path, so a password reset never reaches the service.\n\
         Environment=HOME={home}\n\
         ExecStart={exe} --silent\n\
         Restart=on-failure\n\
         # 5 s at first, growing to 5 min while it keeps failing (systemd 254+;\n\
         # older systemd ignores these two and stays at 5 s).\n\
         RestartSec=5\n\
         RestartSteps=5\n\
         RestartMaxDelaySec=300\n\
         \n\
         [Install]\n\
         WantedBy=multi-user.target\n",
        exe = exe_path,
        home = LINUX_SERVICE_HOME,
    )
}

#[cfg(target_os = "linux")]
fn install_systemd(exe_path: &str) -> Result<()> {
    let unit = build_systemd_unit(exe_path);
    let unit_path = SYSTEMD_UNIT_PATH;
    std::fs::write(unit_path, &unit)
        .with_context(|| format!("Cannot write {unit_path} — run as root"))?;
    println!("Written: {unit_path}");
    run_cmd("systemctl", &["daemon-reload"])?;
    run_cmd("systemctl", &["enable", SERVICE_NAME])?;
    // `restart` (not `start`) so a reinstall over an already-running service
    // actually picks up the new unit file (e.g. HOME) and the rewritten config.
    run_cmd("systemctl", &["restart", SERVICE_NAME])?;
    println!("Service '{SERVICE_NAME}' installed and started.");
    println!("Logs: journalctl -u {SERVICE_NAME} -f");
    Ok(())
}

/// The agent binary a unit written by [`build_systemd_unit`] starts.
#[cfg(target_os = "linux")]
fn unit_exe(unit: &str) -> Option<std::path::PathBuf> {
    unit.lines()
        .find_map(|l| l.trim().strip_prefix("ExecStart="))
        .and_then(|cmd| cmd.split_whitespace().next())
        .map(std::path::PathBuf::from)
}

/// Remove what a self-update leaves beside `exe`: the previous binary
/// (`.old`), an unfinished download (`.new`), a rolled-back image (`.bad`) and
/// the rollback state. Missing files are fine.
#[cfg(any(target_os = "linux", target_os = "windows"))]
fn remove_update_leftovers(exe: &std::path::Path) {
    for p in [
        crate::update::stage::old_path(exe),
        crate::update::stage::new_path(exe),
        crate::update::boot::bad_path(exe),
        crate::update::boot::state_path(exe),
    ] {
        match std::fs::remove_file(&p) {
            Ok(()) => println!("Removed: {}", p.display()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => eprintln!("Cannot remove {}: {e}", p.display()),
        }
    }
}

#[cfg(target_os = "linux")]
fn uninstall_systemd() -> Result<bool> {
    let unit_path = SYSTEMD_UNIT_PATH;
    let had_unit = std::path::Path::new(unit_path).exists();
    run_cmd("systemctl", &["stop", SERVICE_NAME]).ok();
    // A service still running would keep sending heartbeats and undo the
    // "uninstalled" mark reported next, so refuse like Windows does.
    if systemd_is_active() {
        bail!("Service '{SERVICE_NAME}' did not stop — run as root");
    }
    run_cmd("systemctl", &["disable", SERVICE_NAME]).ok();
    // The binary the unit starts (else this one): its update leftovers go too.
    let exe = std::fs::read_to_string(unit_path)
        .ok()
        .and_then(|u| unit_exe(&u))
        .or_else(|| std::env::current_exe().ok());
    if let Some(exe) = exe {
        remove_update_leftovers(&exe);
    }
    if std::path::Path::new(unit_path).exists() {
        std::fs::remove_file(unit_path)
            .with_context(|| format!("Cannot remove {unit_path} — run as root"))?;
    }
    run_cmd("systemctl", &["daemon-reload"])?;
    println!("Service '{SERVICE_NAME}' removed.");
    Ok(had_unit)
}

#[cfg(target_os = "linux")]
fn systemd_is_active() -> bool {
    std::process::Command::new("systemctl")
        .args(["is-active", "--quiet", SERVICE_NAME])
        .status()
        .is_ok_and(|s| s.success())
}

// ── Windows (sc.exe) ──────────────────────────────────────────────────────────

#[cfg(target_os = "windows")]
const INSTALL_START_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
#[cfg(target_os = "windows")]
const UNINSTALL_STOP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// SCM recovery: 5 s, 30 s, then 5 min. SCM repeats the last action for every
/// later failure, so a service that cannot start at all retries every 5 min
/// instead of every 5 s (each try also writes an Event Log entry).
#[cfg_attr(not(windows), allow(dead_code))]
const WINDOWS_FAILURE_ACTIONS: &str = "restart/5000/restart/30000/restart/300000";
/// An hour without failures starts the escalation over.
#[cfg_attr(not(windows), allow(dead_code))]
const WINDOWS_FAILURE_RESET_SECS: &str = "3600";

#[cfg(target_os = "windows")]
fn install_windows_service(exe_path: &str) -> Result<()> {
    let binpath = format!("\"{exe_path}\" --service");
    // A legacy `--silent` registration is reconfigured in place like ours.
    let verb = match registered_state() {
        ServiceState::NotInstalled => "create",
        ServiceState::Running => {
            // Reinstall over a running service: stop it so the new binpath and
            // the rewritten config take effect on the start below.
            run_cmd("sc", &["stop", SERVICE_NAME]).ok();
            if !wait_for_stopped(UNINSTALL_STOP_TIMEOUT) {
                bail!("Service '{SERVICE_NAME}' did not stop for the reinstall");
            }
            "config"
        }
        ServiceState::Stopped => "config",
    };
    run_cmd(
        "sc",
        // obj=: a legacy registration may predate the LocalSystem requirement.
        &[verb, SERVICE_NAME, "binpath=", &binpath, "start=", "auto", "obj=", "LocalSystem"],
    )?;
    run_cmd(
        "sc",
        &["description", SERVICE_NAME, "PeerDesk Remote Access Agent"],
    )?;
    run_cmd(
        "sc",
        &[
            "failure",
            SERVICE_NAME,
            "reset=",
            WINDOWS_FAILURE_RESET_SECS,
            "actions=",
            WINDOWS_FAILURE_ACTIONS,
        ],
    )?;
    // Without this flag the actions above apply only to crashes, not to the
    // service stopping itself with a non-zero exit code (e.g. when it cannot
    // secure its machine dir).
    run_cmd("sc", &["failureflag", SERVICE_NAME, "1"])?;
    run_cmd("sc", &["start", SERVICE_NAME])?;
    if !wait_for_state(INSTALL_START_TIMEOUT, |s| s == ServiceState::Running) {
        bail!(
            "Service '{SERVICE_NAME}' did not reach RUNNING within {}s",
            INSTALL_START_TIMEOUT.as_secs()
        );
    }
    println!("Service '{SERVICE_NAME}' installed and running.");
    Ok(())
}

#[cfg(target_os = "windows")]
fn uninstall_windows_service() -> Result<bool> {
    // Also removes a legacy `--silent` registration.
    if registered_state() == ServiceState::NotInstalled {
        println!("Service '{SERVICE_NAME}' is not installed.");
        return Ok(false);
    }
    run_cmd("sc", &["stop", SERVICE_NAME]).ok();
    if !wait_for_stopped(UNINSTALL_STOP_TIMEOUT) {
        bail!(
            "Service '{SERVICE_NAME}' did not stop within {}s",
            UNINSTALL_STOP_TIMEOUT.as_secs()
        );
    }
    run_cmd("sc", &["delete", SERVICE_NAME])?;
    if let Ok(exe) = std::env::current_exe() {
        remove_update_leftovers(&exe);
    }
    println!("Service '{SERVICE_NAME}' removed.");
    Ok(true)
}

/// Poll `service_state()` every 250 ms until `done` holds or `timeout` passes.
#[cfg(target_os = "windows")]
fn wait_for_state(timeout: std::time::Duration, done: impl Fn(ServiceState) -> bool) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        if done(service_state()) {
            return true;
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

/// Wait for SERVICE_STOPPED exactly (STOP_PENDING is not enough to delete
/// cleanly: the helper may still be running).
#[cfg(target_os = "windows")]
fn wait_for_stopped(timeout: std::time::Duration) -> bool {
    use windows_service::service::ServiceState as S;
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match query_raw_state() {
            Ok(None) | Ok(Some(S::Stopped)) => return true,
            _ => {}
        }
        if std::time::Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
}

/// Raw SCM state; `Ok(None)` when the service does not exist.
#[cfg(target_os = "windows")]
fn query_raw_state() -> Result<Option<windows_service::service::ServiceState>> {
    use windows_service::service::ServiceAccess;
    use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
    const ERROR_SERVICE_DOES_NOT_EXIST: i32 = 1060;

    let manager = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
        .context("open service manager")?;
    let service = match manager.open_service(SERVICE_NAME, ServiceAccess::QUERY_STATUS) {
        Ok(s) => s,
        Err(windows_service::Error::Winapi(e))
            if e.raw_os_error() == Some(ERROR_SERVICE_DOES_NOT_EXIST) =>
        {
            return Ok(None)
        }
        Err(e) => return Err(anyhow::anyhow!("open service {SERVICE_NAME}: {e}")),
    };
    Ok(Some(service.query_status().context("query service status")?.current_state))
}

/// Open the service for status + config and classify any failure. Only
/// ERROR_ACCESS_DENIED means "it exists"; everything else that is not a
/// clean answer is `Failed` (unknown).
#[cfg(target_os = "windows")]
fn query_service() -> ScmQuery {
    use windows_service::service::{ServiceAccess, ServiceState as S};
    use windows_service::service_manager::{ServiceManager, ServiceManagerAccess};
    const ERROR_ACCESS_DENIED: i32 = 5;
    const ERROR_SERVICE_DOES_NOT_EXIST: i32 = 1060;
    let code = |e: &windows_service::Error| match e {
        windows_service::Error::Winapi(io) => io.raw_os_error(),
        _ => None,
    };
    let denied_or_failed = |e: &windows_service::Error| {
        if code(e) == Some(ERROR_ACCESS_DENIED) {
            ScmQuery::AccessDenied
        } else {
            ScmQuery::Failed
        }
    };

    let Ok(manager) = ServiceManager::local_computer(None::<&str>, ServiceManagerAccess::CONNECT)
    else {
        return ScmQuery::Failed;
    };
    let service = match manager.open_service(
        SERVICE_NAME,
        ServiceAccess::QUERY_STATUS | ServiceAccess::QUERY_CONFIG,
    ) {
        Ok(s) => s,
        Err(e) if code(&e) == Some(ERROR_SERVICE_DOES_NOT_EXIST) => return ScmQuery::Missing,
        Err(e) => return denied_or_failed(&e),
    };
    let binpath = match service.query_config() {
        Ok(c) => c.executable_path.to_string_lossy().into_owned(),
        Err(e) => return denied_or_failed(&e),
    };
    match service.query_status() {
        Ok(st) => ScmQuery::Found { running: st.current_state == S::Running, binpath },
        Err(e) => denied_or_failed(&e),
    }
}

// ── Shared ────────────────────────────────────────────────────────────────────

fn run_cmd(program: &str, args: &[&str]) -> Result<()> {
    let out = std::process::Command::new(program)
        .args(args)
        .output()
        .with_context(|| format!("Failed to run: {program} {}", args.join(" ")))?;
    if !out.status.success() {
        bail!(
            "{program} {} exited with {}: {}{}",
            args.join(" "),
            out.status,
            String::from_utf8_lossy(&out.stdout).trim(),
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_name_is_constant() {
        assert_eq!(SERVICE_NAME, "peerdesk-agent");
    }

    #[test]
    fn current_binpath_needs_the_service_flag() {
        assert!(is_current_service_binpath(
            r#""C:\Program Files\PeerDesk\peerdesk-agent.exe" --service"#
        ));
        assert!(is_current_service_binpath(r"C:\PeerDesk\peerdesk-agent.exe --service"));
        // Pre-0.6.3 install.ps1 registration.
        assert!(!is_current_service_binpath(
            r#""C:\Program Files\PeerDesk\peerdesk-agent.exe" --silent"#
        ));
        assert!(!is_current_service_binpath(r"C:\PeerDesk\peerdesk-agent.exe"));
        assert!(!is_current_service_binpath(r"C:\x\peerdesk-agent.exe --session-helper"));
        assert!(!is_current_service_binpath(r"C:\--service-dir\peerdesk-agent.exe --silent"));
        assert!(!is_current_service_binpath(r#""C:\a --service b\peerdesk-agent.exe" --silent"#));
    }

    #[test]
    fn classify_legacy_and_errors_as_not_installed() {
        let found = |running, binpath: &str| ScmQuery::Found { running, binpath: binpath.into() };
        let ours = r#""C:\Program Files\PeerDesk\peerdesk-agent.exe" --service"#;
        let legacy = r#""C:\Program Files\PeerDesk\peerdesk-agent.exe" --silent"#;
        assert_eq!(classify_service(&found(true, ours)), ServiceState::Running);
        assert_eq!(classify_service(&found(false, ours)), ServiceState::Stopped);
        assert_eq!(classify_service(&found(false, legacy)), ServiceState::NotInstalled);
        assert_eq!(classify_service(&found(true, legacy)), ServiceState::NotInstalled);
        assert_eq!(classify_service(&ScmQuery::Missing), ServiceState::NotInstalled);
        assert_eq!(classify_service(&ScmQuery::Failed), ServiceState::NotInstalled);
        assert_eq!(classify_service(&ScmQuery::AccessDenied), ServiceState::Stopped);
    }

    #[test]
    #[cfg(not(windows))]
    fn service_state_non_windows_is_not_installed() {
        assert_eq!(service_state(), ServiceState::NotInstalled);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn systemd_unit_contains_execstart() {
        let unit = build_systemd_unit("/usr/local/bin/peerdesk-agent");
        assert!(unit.contains("ExecStart=/usr/local/bin/peerdesk-agent --silent"));
        assert!(unit.contains("Restart=on-failure"));
        assert!(unit.contains("WantedBy=multi-user.target"));
        // HOME must be pinned so the service and interactive root share one config.
        assert!(unit.contains("Environment=HOME=/root"));
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn the_machine_config_is_the_one_the_systemd_service_reads() {
        // The unit pins HOME; --machine, --get-id and --reset-password must
        // land on that same config.json, whoever runs them.
        let unit = build_systemd_unit("/usr/local/bin/peerdesk-agent");
        assert!(unit.contains(&format!("Environment=HOME={LINUX_SERVICE_HOME}\n")));
        assert_eq!(
            crate::machine::default_dir(),
            std::path::Path::new(LINUX_SERVICE_HOME).join(".config").join("peerdesk")
        );
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn unit_exe_reads_execstart() {
        let unit = build_systemd_unit("/usr/local/bin/peerdesk-agent");
        assert_eq!(
            unit_exe(&unit),
            Some(std::path::PathBuf::from("/usr/local/bin/peerdesk-agent"))
        );
        assert_eq!(unit_exe("[Service]\nType=simple\n"), None);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn uninstall_removes_update_leftovers() {
        let d = tempfile::tempdir().unwrap();
        let exe = d.path().join("peerdesk-agent");
        std::fs::write(&exe, "bin").unwrap();
        std::fs::write(crate::update::stage::old_path(&exe), "old").unwrap();
        std::fs::write(crate::update::stage::new_path(&exe), "new").unwrap();
        std::fs::write(crate::update::boot::bad_path(&exe), "bad").unwrap();
        std::fs::write(crate::update::boot::state_path(&exe), "{}").unwrap();
        remove_update_leftovers(&exe);
        assert!(exe.exists(), "the binary itself is not ours to remove");
        assert!(!crate::update::stage::old_path(&exe).exists());
        assert!(!crate::update::stage::new_path(&exe).exists());
        assert!(!crate::update::boot::bad_path(&exe).exists());
        assert!(!crate::update::boot::state_path(&exe).exists());
        remove_update_leftovers(&exe); // nothing left: no panic
    }

    #[test]
    fn systemd_state_follows_the_unit_file_and_activity() {
        assert_eq!(systemd_state(false, false), ServiceState::NotInstalled);
        assert_eq!(systemd_state(false, true), ServiceState::NotInstalled);
        assert_eq!(systemd_state(true, false), ServiceState::Stopped);
        assert_eq!(systemd_state(true, true), ServiceState::Running);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn systemd_unit_backs_off_a_service_that_keeps_failing() {
        // Never gives up (it is the way into the machine) but stops hammering:
        // 5 s at first, growing to 5 min.
        let unit = build_systemd_unit("/usr/local/bin/peerdesk-agent");
        assert!(unit.contains("RestartSec=5\n"));
        assert!(unit.contains("RestartSteps=5\n"));
        assert!(unit.contains("RestartMaxDelaySec=300\n"));
        assert!(unit.contains("StartLimitIntervalSec=0\n"));
    }

    #[test]
    fn windows_recovery_escalates_instead_of_repeating_5s() {
        // SCM repeats the LAST action forever, so that one sets the pace of a
        // persistent failure.
        let delays: Vec<u64> = WINDOWS_FAILURE_ACTIONS
            .split('/')
            .collect::<Vec<_>>()
            .chunks(2)
            .map(|a| {
                assert_eq!(a[0], "restart");
                a[1].parse().unwrap()
            })
            .collect();
        assert_eq!(delays, [5_000, 30_000, 300_000]);
        assert_eq!(WINDOWS_FAILURE_RESET_SECS, "3600");
    }
}
