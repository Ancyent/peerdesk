//! Agent self-update: version handling, interval parsing and release asset selection.

pub mod boot;
pub mod pubkeys;
pub mod runner;
pub mod stage;
pub mod swap;
pub mod verify;

use std::time::Duration;

/// Version of this build (CI sets PEERDESK_VERSION; falls back to the crate version).
pub const AGENT_VERSION: &str = match option_env!("PEERDESK_VERSION") {
    Some(v) => v,
    None => env!("CARGO_PKG_VERSION"),
};

static APP_VERSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// For an app this library is built into: its version, which is what the
/// person installed, is the one the server is told. Call before `run_agent`.
pub fn set_app_version(version: String) {
    let _ = APP_VERSION.set(version);
}

/// The version the server shows for this machine.
pub fn reported_version() -> &'static str {
    APP_VERSION.get().map_or(AGENT_VERSION, String::as_str)
}

pub const DEFAULT_INTERVAL: &str = "24h";
pub const INTERVAL_HELP: &str =
    "units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h";

const MIN_INTERVAL_SECS: u64 = 5 * 60;
const MAX_INTERVAL_SECS: u64 = 90 * 86400;

/// Parse an update-check interval such as `30m`, `24h`, `7d`, `2w` (5 minutes to 90 days).
pub fn parse_interval(s: &str) -> Result<Duration, String> {
    let err = || format!("invalid update interval '{}' ({INTERVAL_HELP})", s.trim());
    let t = s.trim().to_ascii_lowercase();
    let unit = t.chars().last().ok_or_else(err)?;
    let mult: u64 = match unit {
        'm' => 60,
        'h' => 3600,
        'd' => 86400,
        'w' => 7 * 86400,
        _ => return Err(err()),
    };
    let digits = &t[..t.len() - 1];
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(err());
    }
    let n: u64 = digits.parse().map_err(|_| err())?;
    let secs = n.checked_mul(mult).ok_or_else(err)?;
    if !(MIN_INTERVAL_SECS..=MAX_INTERVAL_SECS).contains(&secs) {
        return Err(err());
    }
    Ok(Duration::from_secs(secs))
}

/// Canonical form of a valid interval: trimmed, lowercase, leading zeros dropped
/// (" 007D " -> "7d"). The server stores the same form.
pub fn normalize_interval(s: &str) -> Result<String, String> {
    parse_interval(s)?;
    let t = s.trim().to_ascii_lowercase();
    let (digits, unit) = t.split_at(t.len() - 1);
    Ok(format!("{}{unit}", digits.trim_start_matches('0')))
}

/// The effective auto-update policy of this machine.
#[derive(Clone, Debug, PartialEq)]
pub struct UpdatePolicy {
    pub auto_update: bool,
    pub interval: String,
}

fn parse_version(s: &str) -> Option<(u64, u64, u64)> {
    let s = s.trim().strip_prefix('v').unwrap_or(s.trim());
    let mut it = s.split('.');
    let mut next = || it.next()?.parse::<u64>().ok();
    let v = (next()?, next()?, next()?);
    if it.next().is_some() {
        return None;
    }
    Some(v)
}

/// True when `v` is a `major.minor.patch` version this updater can compare.
/// A build whose own version fails this can never see a newer release.
pub fn version_parses(v: &str) -> bool {
    parse_version(v).is_some()
}

/// True when `candidate` is a strictly newer `major.minor.patch` than `current`.
/// Unparsable input on either side yields false.
pub fn is_newer(candidate: &str, current: &str) -> bool {
    match (parse_version(candidate), parse_version(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

/// Exit code that asks a supervisor to start the freshly swapped-in binary:
/// the Windows SCM (recovery actions) always, and systemd only when exec
/// fails on Linux (see [`exit_after_failed_exec`]).
pub const UPDATE_RESTART_EXIT_CODE: i32 = 75;

/// How a self-updating agent starts its new binary after a swap.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum RestartPlan {
    /// Replace this process with the new binary (same PID, same args).
    ExecSelf,
    /// Start the new binary (same args), then exit 0.
    SpawnAndExit,
}

/// True when systemd supervises this very process: `INVOCATION_ID` is set
/// AND we are the unit's main process (our units are system services, so
/// the parent is PID 1). The env var alone is inherited by anything started
/// from a shell inside a user unit (terminal, tmux, nohup).
pub fn under_systemd(invocation_id_present: bool, ppid: u32) -> bool {
    invocation_id_present && ppid == 1
}

/// Linux always execs in place, under systemd too: exec keeps the PID, so the
/// unit (Type=simple) sees no exit and its restart back-off never grows, as it
/// would if every update exited non-zero. Windows has no exec.
pub fn restart_plan(is_windows: bool) -> RestartPlan {
    if is_windows {
        RestartPlan::SpawnAndExit
    } else {
        RestartPlan::ExecSelf
    }
}

/// Windows service, after an update or a rollback: the command that starts the
/// service again ~2 s after this process has exited, so the restart does not
/// wait for the SCM recovery escalation (5 s, 30 s, then 5 min within an hour).
/// Returns `(program, raw command line)` for `cmd.exe /c`; `None` when the
/// system root would need quoting inside it (recovery then restarts us).
pub fn service_restart_command(system_root: &str, service: &str) -> Option<(String, String)> {
    let plain = |s: &str| {
        !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '\\' | '_' | '-' | '.'))
    };
    if !plain(system_root) || !plain(service) {
        return None;
    }
    let sys = format!("{}\\System32", system_root.trim_end_matches('\\'));
    Some((
        format!("{sys}\\cmd.exe"),
        format!("/d /c \"{sys}\\PING.EXE -n 3 127.0.0.1 >nul & {sys}\\sc.exe start {service} >nul\""),
    ))
}

/// When exec of the new binary failed: under systemd, exit with
/// [`UPDATE_RESTART_EXIT_CODE`] so `Restart=on-failure` starts the new binary
/// (better than running on as a swapped-out one). Otherwise nobody would
/// restart us, so the error is returned instead.
pub fn exit_after_failed_exec(under_systemd: bool) -> Option<i32> {
    under_systemd.then_some(UPDATE_RESTART_EXIT_CODE)
}

/// The running executable's path, if it can be replaced in place. On Linux a
/// binary already replaced on disk shows up as `... (deleted)`.
pub fn usable_exe(exe: std::io::Result<std::path::PathBuf>) -> Result<std::path::PathBuf, String> {
    let exe = exe.map_err(|e| format!("cannot locate the running executable: {e}"))?;
    if exe.to_string_lossy().ends_with(" (deleted)") {
        return Err(format!("{} was replaced on disk", exe.display()));
    }
    Ok(exe)
}

/// Start the swapped-in binary per [`restart_plan`]. Only returns on failure.
pub fn restart_into_new_binary(exe: &std::path::Path) -> anyhow::Error {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    match restart_plan(cfg!(windows)) {
        RestartPlan::ExecSelf => {
            #[cfg(unix)]
            {
                use std::os::unix::process::CommandExt;
                // exec only returns on failure.
                let e = std::process::Command::new(exe).args(&args).exec();
                let err = anyhow::anyhow!("exec {} failed: {e}", exe.display());
                let systemd = under_systemd(
                    std::env::var_os("INVOCATION_ID").is_some(),
                    std::os::unix::process::parent_id(),
                );
                if let Some(code) = exit_after_failed_exec(systemd) {
                    tracing::error!("{err}; exiting {code} so systemd restarts the agent");
                    // Let the non-blocking file logger write the line above.
                    std::thread::sleep(std::time::Duration::from_millis(250));
                    std::process::exit(code);
                }
                err
            }
            #[cfg(not(unix))]
            {
                anyhow::anyhow!("exec is not available on this platform")
            }
        }
        RestartPlan::SpawnAndExit => match std::process::Command::new(exe).args(&args).spawn() {
            Ok(_) => std::process::exit(0),
            Err(e) => anyhow::anyhow!("starting {} failed: {e}", exe.display()),
        },
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Variant {
    Windows,
    Linux,
    LinuxHeadless,
}

pub fn this_variant() -> Variant {
    #[cfg(windows)]
    {
        Variant::Windows
    }
    #[cfg(all(not(windows), feature = "gui-capture"))]
    {
        Variant::Linux
    }
    #[cfg(all(not(windows), not(feature = "gui-capture")))]
    {
        Variant::LinuxHeadless
    }
}

/// Release asset file name for a variant; `tag` keeps its leading `v`.
pub fn asset_name(v: Variant, tag: &str) -> String {
    match v {
        Variant::Windows => format!("peerdesk-agent-windows-x86_64-{tag}.exe"),
        Variant::Linux => format!("peerdesk-agent-linux-x86_64-{tag}"),
        Variant::LinuxHeadless => format!("peerdesk-agent-linux-x86_64-headless-{tag}"),
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct ReleaseAsset {
    pub name: String,
    pub size: u64,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Decision {
    UpToDate,
    NoAsset,
    NoSignature,
    Fetch { tag: String, asset: ReleaseAsset },
}

/// Decide what to do given the `/api/releases/latest` JSON.
pub fn decide(latest_json: &serde_json::Value, v: Variant, current: &str) -> Decision {
    let Some(tag) = latest_json.get("tag_name").and_then(|t| t.as_str()) else {
        return Decision::UpToDate;
    };
    if !is_newer(tag, current) {
        return Decision::UpToDate;
    }
    let assets = latest_json
        .get("assets")
        .and_then(|a| a.as_array())
        .map(|a| a.as_slice())
        .unwrap_or(&[]);
    let want = asset_name(v, tag);
    let want_sig = format!("{want}.sig");
    let find = |n: &str| assets.iter().find(|a| a.get("name").and_then(|x| x.as_str()) == Some(n));
    let Some(asset) = find(&want) else {
        return Decision::NoAsset;
    };
    if find(&want_sig).is_none() {
        return Decision::NoSignature;
    }
    Decision::Fetch {
        tag: tag.to_string(),
        asset: ReleaseAsset {
            name: want,
            size: asset.get("size").and_then(|s| s.as_u64()).unwrap_or(0),
        },
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_parses_only_plain_semver() {
        assert!(super::version_parses("0.6.8"));
        assert!(super::version_parses("v1.2.3"));
        assert!(!super::version_parses("nightly"));
        assert!(!super::version_parses("0.6.8-rc1"));
        assert!(!super::version_parses("0.6"));
        assert!(!super::version_parses(""));
    }

    use super::*;
    use serde_json::json;
    use std::time::Duration;

    #[test]
    fn parse_interval_valid() {
        assert_eq!(parse_interval("24h").unwrap(), Duration::from_secs(86400));
        assert_eq!(parse_interval("5m").unwrap(), Duration::from_secs(300));
        assert_eq!(parse_interval("90d").unwrap(), Duration::from_secs(90 * 86400));
        assert_eq!(parse_interval("2w").unwrap(), Duration::from_secs(14 * 86400));
        assert_eq!(parse_interval(" 24H ").unwrap(), Duration::from_secs(86400));
    }

    #[test]
    fn parse_interval_invalid() {
        for s in ["4m", "0m", "91d", "24", "h", "1.5h", ""] {
            let e = parse_interval(s).unwrap_err();
            assert!(e.contains(INTERVAL_HELP), "{s}: {e}");
        }
    }

    #[test]
    fn version_compare() {
        assert!(is_newer("v0.6.8", "0.6.7"));
        assert!(!is_newer("0.6.7", "0.6.7"));
        assert!(is_newer("0.10.0", "0.9.9"));
        assert!(!is_newer("garbage", "0.6.7"));
    }

    #[test]
    fn asset_names() {
        assert_eq!(asset_name(Variant::Windows, "v0.6.8"), "peerdesk-agent-windows-x86_64-v0.6.8.exe");
        assert_eq!(asset_name(Variant::Linux, "v0.6.8"), "peerdesk-agent-linux-x86_64-v0.6.8");
        assert_eq!(
            asset_name(Variant::LinuxHeadless, "v0.6.8"),
            "peerdesk-agent-linux-x86_64-headless-v0.6.8"
        );
    }

    fn release(tag: &str, assets: &[(&str, u64)]) -> serde_json::Value {
        json!({"tag_name": tag, "assets": assets.iter().map(|(n, s)| json!({"name": n, "size": s})).collect::<Vec<_>>()})
    }

    #[test]
    fn decide_cases() {
        let name = "peerdesk-agent-linux-x86_64-v0.6.8";
        let sig = format!("{name}.sig");
        let ok = release("v0.6.8", &[(name, 100), (&sig, 10)]);
        assert_eq!(
            decide(&ok, Variant::Linux, "0.6.7"),
            Decision::Fetch { tag: "v0.6.8".into(), asset: ReleaseAsset { name: name.into(), size: 100 } }
        );
        assert_eq!(decide(&ok, Variant::Linux, "0.6.8"), Decision::UpToDate);
        // Not newer wins over missing assets.
        assert_eq!(decide(&release("v0.6.8", &[]), Variant::Linux, "0.6.8"), Decision::UpToDate);
        let nosig = release("v0.6.8", &[(name, 100)]);
        assert_eq!(decide(&nosig, Variant::Linux, "0.6.7"), Decision::NoSignature);
        let other = release("v0.6.8", &[("something-else", 1)]);
        assert_eq!(decide(&other, Variant::Linux, "0.6.7"), Decision::NoAsset);
    }

    #[test]
    fn restart_plan_per_mode() {
        // Linux always execs in place, systemd included: exec keeps the PID,
        // so the unit sees no exit and its restart back-off never grows.
        assert_eq!(restart_plan(false), RestartPlan::ExecSelf);
        // Windows has no exec: start the new binary, then leave.
        assert_eq!(restart_plan(true), RestartPlan::SpawnAndExit);
    }

    #[test]
    fn failed_exec_falls_back_to_the_unit_restart_only_under_systemd() {
        assert_eq!(UPDATE_RESTART_EXIT_CODE, 75);
        assert_eq!(exit_after_failed_exec(true), Some(UPDATE_RESTART_EXIT_CODE));
        // Nobody would restart a foreground agent: report the error instead.
        assert_eq!(exit_after_failed_exec(false), None);
    }

    #[test]
    fn systemd_only_when_we_are_the_units_main_process() {
        assert!(under_systemd(true, 1));
        // INVOCATION_ID inherited from a terminal/tmux/nohup under a user unit:
        // exiting 75 there would leave nobody to restart us.
        assert!(!under_systemd(true, 4242));
        assert!(!under_systemd(false, 1));
    }

    #[test]
    fn exe_path_rejects_a_replaced_running_binary() {
        use std::path::PathBuf;
        let ok = PathBuf::from("/usr/local/bin/peerdesk-agent");
        assert_eq!(usable_exe(Ok(ok.clone())).unwrap(), ok);
        assert!(usable_exe(Ok(PathBuf::from("/usr/local/bin/peerdesk-agent (deleted)"))).is_err());
        assert!(usable_exe(Err(std::io::Error::other("no /proc"))).is_err());
    }

    #[test]
    fn service_restart_command_waits_then_starts_the_service() {
        let (prog, args) = service_restart_command(r"C:\Windows", "peerdesk-agent").unwrap();
        assert_eq!(prog, r"C:\Windows\System32\cmd.exe");
        assert_eq!(
            args,
            r#"/d /c "C:\Windows\System32\PING.EXE -n 3 127.0.0.1 >nul & C:\Windows\System32\sc.exe start peerdesk-agent >nul""#
        );
        assert_eq!(
            service_restart_command(r"C:\Windows\", "peerdesk-agent").unwrap().0,
            r"C:\Windows\System32\cmd.exe"
        );
    }

    #[test]
    fn service_restart_command_refuses_what_cmd_would_misparse() {
        assert!(service_restart_command(r"C:\My Windows", "peerdesk-agent").is_none());
        assert!(service_restart_command(r"C:\Windows", "a&b").is_none());
        assert!(service_restart_command("", "peerdesk-agent").is_none());
        assert!(service_restart_command("C:\\Win\"dows", "peerdesk-agent").is_none());
    }

    #[test]
    fn normalize_interval_is_canonical() {
        assert_eq!(normalize_interval(" 007D ").unwrap(), "7d");
        assert_eq!(normalize_interval("0024h").unwrap(), "24h");
        assert_eq!(normalize_interval("2W").unwrap(), "2w");
        assert!(normalize_interval("4m").is_err());
    }
}
