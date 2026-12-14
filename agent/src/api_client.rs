use anyhow::Result;
use crate::update::{normalize_interval, reported_version, UpdatePolicy};
use serde::{Deserialize, Serialize};

pub const REGISTER_PATH: &str = "/machines/register";
pub const STATUS_PATH: &str = "/machines/status";
pub const REDEEM_PATH: &str = "/tokens/redeem";

/// Which kind of credential the agent was given.
#[derive(Debug, PartialEq)]
pub enum CredentialKind {
    ApiKey,
    Token,
}

/// Classify a credential: `pd_`-prefixed strings are long-lived api keys; anything
/// else (e.g. an `XXXX-XXXX` registration token) is treated as a registration token.
pub fn credential_kind(cred: &str) -> CredentialKind {
    if cred.starts_with("pd_") {
        CredentialKind::ApiKey
    } else {
        CredentialKind::Token
    }
}

#[derive(Debug, Serialize)]
struct TokenRedeemRequest {
    token: String,
    peer_id: String,
    name: String,
    os: Option<String>,
}

/// Response from `/tokens/redeem`: the created machine plus a durable api-key the
/// agent must persist and use for all later authenticated calls.
#[derive(Debug, Deserialize)]
pub struct RedeemResponse {
    pub id: String,
    pub peer_id: String,
    pub name: String,
    pub approval_status: String,
    pub api_key: String,
}

/// Redeem a single-use registration token: the server creates the machine and
/// returns a durable api-key. Sends NO auth header (the token authenticates itself).
pub async fn redeem_token(api_url: &str, token: &str, peer_id: &str) -> Result<RedeemResponse> {
    let client = reqwest::Client::new();
    let os = std::env::consts::OS.to_string();
    let body = TokenRedeemRequest {
        token: token.to_string(),
        peer_id: peer_id.to_string(),
        name: format!("{} ({})", get_hostname(), os),
        os: Some(os),
    };
    let res = client
        .post(format!("{}{}", api_url, REDEEM_PATH))
        .json(&body)
        .send()
        .await?;
    if !res.status().is_success() {
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        return Err(anyhow::anyhow!("Token redeem failed {}: {}", status, text));
    }
    Ok(res.json::<RedeemResponse>().await?)
}

#[derive(Debug, Serialize)]
struct MachineRegisterRequest {
    peer_id: String,
    name: String,
    os: Option<String>,
    agent_version: String,
    auto_update: bool,
    update_check_interval: String,
    update_policy_explicit: bool,
}

fn register_body(peer_id: &str, policy: &UpdatePolicy, explicit: bool) -> MachineRegisterRequest {
    let os = std::env::consts::OS.to_string();
    MachineRegisterRequest {
        peer_id: peer_id.to_string(),
        name: format!("{} ({})", get_hostname(), os),
        os: Some(os),
        agent_version: reported_version().to_string(),
        auto_update: policy.auto_update,
        update_check_interval: policy.interval.clone(),
        update_policy_explicit: explicit,
    }
}

#[derive(Debug, Deserialize)]
pub struct MachineOut {
    pub id: String,
    pub peer_id: String,
    pub name: String,
    pub approval_status: String,  // "pending" | "approved" | "denied"
}

#[derive(Debug, Deserialize)]
struct ApprovalStatusResponse {
    approval_status: String,
}

/// Register machine via API key. Returns machine record with initial approval_status.
pub async fn register_machine(
    api_url: &str,
    api_key: &str,
    peer_id: &str,
    policy: &UpdatePolicy,
    explicit: bool,
) -> Result<MachineOut> {
    let client = reqwest::Client::new();
    let body = register_body(peer_id, policy, explicit);

    let res = client
        .post(format!("{}{}", api_url, REGISTER_PATH))
        .header("X-API-Key", api_key)
        .json(&body)
        .send()
        .await?;

    if res.status().as_u16() == 409 {
        tracing::info!("peer_id={} already registered, checking current status", peer_id);
        // If the re-check fails, default to "pending" (conservative) so a
        // denied machine can never bypass denial via a transient error.
        let status = check_approval_status(api_url, api_key, peer_id).await
            .unwrap_or_else(|e| {
                tracing::warn!("Approval re-check failed, treating as pending: {}", e);
                "pending".to_string()
            });
        return Ok(MachineOut {
            id: String::new(),
            peer_id: peer_id.to_string(),
            name: body.name,
            approval_status: status,
        });
    }

    if !res.status().is_success() {
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        return Err(anyhow::anyhow!("API register failed {}: {}", status, text));
    }

    Ok(res.json::<MachineOut>().await?)
}

/// Poll the server once for the current approval status of this machine.
pub async fn check_approval_status(api_url: &str, api_key: &str, peer_id: &str) -> Result<String> {
    let client = reqwest::Client::new();
    let res = client
        .get(format!("{}{}/{}", api_url, STATUS_PATH, peer_id))
        .header("X-API-Key", api_key)
        .send()
        .await?;

    if !res.status().is_success() {
        return Err(anyhow::anyhow!("Status check failed: {}", res.status()));
    }

    Ok(res.json::<ApprovalStatusResponse>().await?.approval_status)
}

/// The heartbeat carries the agent's API key: the server refuses a key from
/// another account, so a known peer_id alone cannot keep a machine online.
fn heartbeat_request(
    client: &reqwest::Client,
    api_url: &str,
    api_key: &str,
    peer_id: &str,
    online: bool,
) -> reqwest::RequestBuilder {
    heartbeat_request_for(client, api_url, api_key, peer_id, online, reported_version())
}

fn heartbeat_request_for(
    client: &reqwest::Client,
    api_url: &str,
    api_key: &str,
    peer_id: &str,
    online: bool,
    version: &str,
) -> reqwest::RequestBuilder {
    client
        .patch(format!("{}/machines/{}/heartbeat", api_url, peer_id))
        .query(&[("online", if online { "true" } else { "false" }), ("version", version)])
        .header("X-API-Key", api_key)
}

#[derive(Deserialize)]
struct PolicyResponse {
    auto_update: bool,
    update_check_interval: String,
}

/// Read the heartbeat answer: a 200 with a valid policy, else `None`
/// (204 = machine unknown to the server; anything malformed is ignored).
pub fn parse_policy_response(status: u16, body: &str) -> Option<UpdatePolicy> {
    if status != 200 {
        return None;
    }
    let r: PolicyResponse = serde_json::from_str(body).ok()?;
    let interval = normalize_interval(&r.update_check_interval).ok()?;
    Some(UpdatePolicy { auto_update: r.auto_update, interval })
}

/// What a heartbeat told the agent.
#[derive(Debug, PartialEq)]
pub enum HeartbeatAnswer {
    /// The server knows this machine; carries its update policy when it sent one.
    Known(Option<UpdatePolicy>),
    /// 204: the server has no such machine — it was removed from the dashboard
    /// while the agent kept running.
    Unknown,
}

/// Classify a successful heartbeat answer. A keyed heartbeat gets 200 with the
/// policy when the machine exists and an empty 204 when it does not.
pub fn classify_heartbeat(status: u16, body: &str) -> HeartbeatAnswer {
    if status == 204 {
        return HeartbeatAnswer::Unknown;
    }
    HeartbeatAnswer::Known(parse_policy_response(status, body))
}

pub async fn send_heartbeat(
    api_url: &str,
    api_key: &str,
    peer_id: &str,
    online: bool,
) -> Result<HeartbeatAnswer> {
    let client = reqwest::Client::new();
    let res = heartbeat_request(&client, api_url, api_key, peer_id, online)
        .send()
        .await?;
    let status = res.status();
    if !status.is_success() {
        tracing::warn!("Heartbeat failed for peer_id={}: {}", peer_id, status);
        return Ok(HeartbeatAnswer::Known(None));
    }
    let body = res.text().await.unwrap_or_default();
    Ok(classify_heartbeat(status.as_u16(), &body))
}

/// Tell the server this machine's service was uninstalled, so the dashboard
/// lists it under Uninstalled. Called by `--uninstall-service` after the
/// service has stopped (its last heartbeat would otherwise clear the mark).
pub async fn report_uninstalled(api_url: &str, api_key: &str, peer_id: &str) -> Result<()> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()?;
    let res = uninstalled_request(&client, api_url, api_key, peer_id).send().await?;
    if !res.status().is_success() {
        anyhow::bail!("server answered {}", res.status());
    }
    Ok(())
}

fn uninstalled_request(
    client: &reqwest::Client,
    api_url: &str,
    api_key: &str,
    peer_id: &str,
) -> reqwest::RequestBuilder {
    client
        .post(format!("{}/machines/{}/uninstalled", api_url, peer_id))
        .header("X-API-Key", api_key)
}

#[derive(Debug, Deserialize)]
pub struct TurnCredentials {
    pub urls: Vec<String>,
    pub username: String,
    pub credential: String,
}

/// Fetch TURN/STUN ICE servers from the server, authenticated with the agent's
/// API key. Lets media traverse NAT / different subnets via the relay. Returns
/// Err in standalone mode or when the server has no TURN configured; the caller
/// falls back to public STUN.
pub async fn fetch_turn_credentials(api_url: &str, api_key: &str) -> Result<TurnCredentials> {
    let client = reqwest::Client::new();
    let res = client
        .get(format!("{}/turn/agent-credentials", api_url))
        .header("X-API-Key", api_key)
        .send()
        .await?;
    if !res.status().is_success() {
        return Err(anyhow::anyhow!(
            "TURN credentials fetch failed: {}",
            res.status()
        ));
    }
    Ok(res.json::<TurnCredentials>().await?)
}

fn get_hostname() -> String {
    std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME")) // Windows
        .or_else(|_| std::fs::read_to_string("/etc/hostname").map(|s| s.trim().to_string()))
        .map(|s| s.trim().to_string())
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Unknown".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hostname_not_empty() {
        let h = get_hostname();
        assert!(!h.is_empty());
    }

    #[test]
    fn the_heartbeat_sends_the_api_key() {
        let client = reqwest::Client::new();
        let req = heartbeat_request(&client, "http://srv/api", "pd_key", "123456789", true)
            .build()
            .unwrap();
        assert_eq!(req.method(), reqwest::Method::PATCH);
        assert_eq!(
            req.url().as_str(),
            format!(
                "http://srv/api/machines/123456789/heartbeat?online=true&version={}",
                crate::update::AGENT_VERSION
            )
        );
        assert_eq!(req.headers().get("X-API-Key").unwrap(), "pd_key");
    }

    #[test]
    fn uninstalled_request_posts_with_the_key() {
        let client = reqwest::Client::new();
        let req = uninstalled_request(&client, "http://srv/api", "pd_key", "123456789")
            .build()
            .unwrap();
        assert_eq!(req.method(), reqwest::Method::POST);
        assert_eq!(req.url().as_str(), "http://srv/api/machines/123456789/uninstalled");
        assert_eq!(req.headers().get("X-API-Key").unwrap(), "pd_key");
    }

    #[test]
    fn the_heartbeat_encodes_the_version() {
        let client = reqwest::Client::new();
        let req = heartbeat_request_for(&client, "http://srv/api", "pd_key", "123456789", false, "1.0.0+a b&c=d")
            .build()
            .unwrap();
        let pairs: Vec<(String, String)> = req.url().query_pairs().into_owned().collect();
        assert_eq!(
            pairs,
            vec![
                ("online".to_string(), "false".to_string()),
                ("version".to_string(), "1.0.0+a b&c=d".to_string()),
            ]
        );
    }

    #[test]
    fn policy_response_parsing() {
        let p = parse_policy_response(200, r#"{"auto_update": false, "update_check_interval": "7d"}"#).unwrap();
        assert_eq!(p, UpdatePolicy { auto_update: false, interval: "7d".into() });
        assert_eq!(parse_policy_response(204, ""), None);
        assert_eq!(parse_policy_response(500, r#"{"auto_update": true, "update_check_interval": "7d"}"#), None);
        assert_eq!(parse_policy_response(200, r#"{"auto_update": true, "update_check_interval": "4m"}"#), None);
        assert_eq!(parse_policy_response(200, "garbage"), None);
    }

    #[test]
    fn heartbeat_classification() {
        assert_eq!(classify_heartbeat(204, ""), HeartbeatAnswer::Unknown);
        assert_eq!(
            classify_heartbeat(200, r#"{"auto_update": true, "update_check_interval": "24h"}"#),
            HeartbeatAnswer::Known(Some(UpdatePolicy { auto_update: true, interval: "24h".into() }))
        );
        assert_eq!(classify_heartbeat(200, "garbage"), HeartbeatAnswer::Known(None));
    }

    #[test]
    fn register_body_carries_the_policy() {
        let policy = UpdatePolicy { auto_update: true, interval: "24h".into() };
        let body = register_body("123456789", &policy, true);
        let v = serde_json::to_value(&body).unwrap();
        assert_eq!(v["agent_version"], crate::update::AGENT_VERSION);
        assert_eq!(v["auto_update"], true);
        assert_eq!(v["update_check_interval"], "24h");
        assert_eq!(v["update_policy_explicit"], true);
    }

    #[test]
    fn register_path_constant() {
        assert_eq!(REGISTER_PATH, "/machines/register");
    }

    #[test]
    fn status_path_constant() {
        assert_eq!(STATUS_PATH, "/machines/status");
    }

    #[test]
    fn credential_kind_classifies() {
        assert_eq!(credential_kind("pd_abc123"), CredentialKind::ApiKey);
        assert_eq!(credential_kind("AB12-CD34"), CredentialKind::Token);
        assert_eq!(credential_kind(""), CredentialKind::Token);
    }

    #[test]
    fn redeem_response_deserializes_and_ignores_extra() {
        let json = r#"{"id":"m1","peer_id":"123","name":"n","os":"linux","approval_status":"approved","api_key":"pd_xyz","company_id":null}"#;
        let r: RedeemResponse = serde_json::from_str(json).unwrap();
        assert_eq!(r.api_key, "pd_xyz");
        assert_eq!(r.approval_status, "approved");
        assert_eq!(r.peer_id, "123");
    }

    #[test]
    fn redeem_request_serializes_expected_shape() {
        let body = TokenRedeemRequest { token: "T".into(), peer_id: "P".into(), name: "N".into(), os: Some("linux".into()) };
        let v = serde_json::to_value(&body).unwrap();
        assert_eq!(v["token"], "T");
        assert_eq!(v["peer_id"], "P");
        assert_eq!(v["os"], "linux");
    }
}
