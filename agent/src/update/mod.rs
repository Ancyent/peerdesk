//! Agent self-update: version handling, interval parsing and release asset selection.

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

/// True when `candidate` is a strictly newer `major.minor.patch` than `current`.
/// Unparsable input on either side yields false.
pub fn is_newer(candidate: &str, current: &str) -> bool {
    match (parse_version(candidate), parse_version(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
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
    fn normalize_interval_is_canonical() {
        assert_eq!(normalize_interval(" 007D ").unwrap(), "7d");
        assert_eq!(normalize_interval("0024h").unwrap(), "24h");
        assert_eq!(normalize_interval("2W").unwrap(), "2w");
        assert!(normalize_interval("4m").is_err());
    }
}
