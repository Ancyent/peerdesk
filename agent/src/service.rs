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

/// Remove the system service.
#[allow(unreachable_code)]
pub fn uninstall_service() -> Result<()> {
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

/// Query the Windows SCM for the service. Non-Windows: always `NotInstalled`
/// (the systemd unit is not consulted; the machine-config switch is Windows-only).
pub fn service_state() -> ServiceState {
    #[cfg(target_os = "windows")]
    {
        use windows_service::service::ServiceState as S;
        match query_raw_state() {
            Ok(None) => ServiceState::NotInstalled,
            Ok(Some(S::Running)) => ServiceState::Running,
            Ok(Some(_)) => ServiceState::Stopped,
            // Exists but cannot be queried (e.g. access denied): treat as installed.
            Err(_) => ServiceState::Stopped,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        ServiceState::NotInstalled
    }
}

/// Stop and start the Windows service so its helper re-reads the machine
/// config (e.g. after `--reset-password`). Non-Windows: unsupported.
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
    #[cfg(not(target_os = "windows"))]
    bail!("Service restart is only supported on Windows")
}

// ── Linux (systemd) ───────────────────────────────────────────────────────────

#[cfg(target_os = "linux")]
pub fn build_systemd_unit(exe_path: &str) -> String {
    format!(
        "[Unit]\n\
         Description=PeerDesk Remote Access Agent\n\
         After=network-online.target\n\
         Wants=network-online.target\n\
         \n\
         [Service]\n\
         Type=simple\n\
         # Pin HOME so the service reads the SAME config the interactive root\n\
         # commands (install, --reset-password) write. Without this the service\n\
         # inherits systemd's HOME (often unset) and dirs::config_dir() resolves\n\
         # to a different path, so a password reset never reaches the service.\n\
         Environment=HOME=/root\n\
         ExecStart={exe} --silent\n\
         Restart=on-failure\n\
         RestartSec=5\n\
         \n\
         [Install]\n\
         WantedBy=multi-user.target\n",
        exe = exe_path
    )
}

#[cfg(target_os = "linux")]
fn install_systemd(exe_path: &str) -> Result<()> {
    let unit = build_systemd_unit(exe_path);
    let unit_path = format!("/etc/systemd/system/{}.service", SERVICE_NAME);
    std::fs::write(&unit_path, &unit)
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

#[cfg(target_os = "linux")]
fn uninstall_systemd() -> Result<()> {
    run_cmd("systemctl", &["stop", SERVICE_NAME]).ok();
    run_cmd("systemctl", &["disable", SERVICE_NAME]).ok();
    let unit_path = format!("/etc/systemd/system/{}.service", SERVICE_NAME);
    if std::path::Path::new(&unit_path).exists() {
        std::fs::remove_file(&unit_path)
            .with_context(|| format!("Cannot remove {unit_path} — run as root"))?;
    }
    run_cmd("systemctl", &["daemon-reload"])?;
    println!("Service '{SERVICE_NAME}' removed.");
    Ok(())
}

// ── Windows (sc.exe) ──────────────────────────────────────────────────────────

#[cfg(target_os = "windows")]
const INSTALL_START_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
#[cfg(target_os = "windows")]
const UNINSTALL_STOP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

#[cfg(target_os = "windows")]
fn install_windows_service(exe_path: &str) -> Result<()> {
    let binpath = format!("\"{exe_path}\" --service");
    let verb = match service_state() {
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
        &[verb, SERVICE_NAME, "binpath=", &binpath, "start=", "auto"],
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
            "60",
            "actions=",
            "restart/5000/restart/5000/restart/5000",
        ],
    )?;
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
fn uninstall_windows_service() -> Result<()> {
    if service_state() == ServiceState::NotInstalled {
        println!("Service '{SERVICE_NAME}' is not installed.");
        return Ok(());
    }
    run_cmd("sc", &["stop", SERVICE_NAME]).ok();
    if !wait_for_stopped(UNINSTALL_STOP_TIMEOUT) {
        bail!(
            "Service '{SERVICE_NAME}' did not stop within {}s",
            UNINSTALL_STOP_TIMEOUT.as_secs()
        );
    }
    run_cmd("sc", &["delete", SERVICE_NAME])?;
    println!("Service '{SERVICE_NAME}' removed.");
    Ok(())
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
}
