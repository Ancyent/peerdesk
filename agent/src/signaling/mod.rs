use crate::permissions::Credentials;
use anyhow::Result;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::{Receiver, Sender};
use tokio_tungstenite::{connect_async, tungstenite::Message};

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SignalingMessage {
    Register {
        peer_id: String,
        password_hash: String,
        hmac_key: String,
        /// A second password that works too, shown on the host's screen.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        temporary_password_hash: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        temporary_hmac_key: Option<String>,
    },
    Registered {
        peer_id: String,
        /// Whether the server checks the temporary password as well.
        #[serde(default)]
        takes_temporary: bool,
    },
    ViewerJoined {
        viewer_id: String,
    },
    ViewerPending {
        viewer_id: String,
        remote_ip: String,
        /// The account's name. Absent when the viewer is not signed in, and
        /// from a server older than this field.
        #[serde(default)]
        viewer_name: Option<String>,
        /// The session this viewer had and lost, when its program comes back
        /// by itself.
        #[serde(default)]
        resumes: Option<String>,
        /// Which password they used, when this host has two.
        #[serde(default)]
        password_kind: Option<crate::permissions::PasswordKind>,
    },
    Approve {
        viewer_id: String,
    },
    Deny {
        viewer_id: String,
    },
    Denied {
        reason: String,
    },
    Offer {
        sdp: String,
    },
    Answer {
        sdp: String,
    },
    IceCandidate {
        candidate: serde_json::Value,
    },
    Error {
        code: String,
    },
    SwitchDisplay {
        index: usize,
    },
    DisplayList {
        displays: Vec<crate::capture::DisplayInfo>,
    },
    SessionMode {
        mode: String,
    },
    /// What this host permits for the session being set up. Sent on `Offer`,
    /// beside `SessionMode`, so the viewer can decide what to draw before the
    /// peer connection exists — a capability list delivered over a data
    /// channel would arrive after the toolbar is already on screen.
    ///
    /// Booleans rather than a list of names: a viewer that does not
    /// recognise a name cannot tell "denied" from "this build is older than
    /// the name", and an unknown field is simply ignored.
    ///
    /// `profile` names the permission profile these booleans came from
    /// ("attended" or "unattended"), so a viewer can say *why* a control is
    /// missing. Viewers that predate it ignore it.
    ///
    /// `clipboard` is the one a viewer must read the other way round: agents
    /// older than clipboard sync never send it, and they accept a clipboard
    /// channel only to drop what arrives on it, so its absence means "no
    /// clipboard", not "permitted".
    ///
    /// `audio` reads the same way: agents older than host audio send no audio
    /// track, so absent means "no audio" and the viewer draws no mute control.
    ///
    /// `ctrl_alt_del` says whether that combination does anything here: on
    /// Windows only the service can bring up the security screen. Absent means
    /// an older agent, which never said.
    Capabilities {
        input: bool,
        file_transfer: bool,
        terminal: bool,
        profile: crate::config::PermissionProfile,
        #[serde(default)]
        clipboard: bool,
        #[serde(default)]
        audio: bool,
        #[serde(default)]
        ctrl_alt_del: bool,
        /// The viewer may ask for a pointer of its own. Absent: an older agent.
        #[serde(default)]
        own_pointer: bool,
        /// The system here, as `std::env::consts::OS` names it. A viewer on a
        /// Mac sends other keys to another Mac. Absent: an older agent.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        os: Option<String>,
    },
    /// Someone at this machine ended the session, or (`idle`) the machine did
    /// because nothing was done in it. The viewer must not come back by
    /// itself, as it would after a lost connection.
    SessionEnded {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        idle: bool,
    },
}

/// What this host registers as.
pub struct Host {
    pub peer_id: String,
    pub password: Credentials,
    /// Works beside `password`, where the server knows how.
    pub temporary: Option<Credentials>,
    /// Told whether the server does.
    pub temporary_works: Option<tokio::sync::watch::Sender<bool>>,
}

pub async fn run(
    signaling_url: &str,
    host: Host,
    to_webrtc: Sender<SignalingMessage>,
    mut from_webrtc: Receiver<SignalingMessage>,
    connected: Option<tokio::sync::watch::Sender<bool>>,
) -> Result<()> {
    let peer_id = host.peer_id.as_str();
    // Reports registration state to whoever asked (the service helper's
    // status file). Only real transitions are published.
    let set_connected = |up: bool| {
        if let Some(tx) = &connected {
            tx.send_if_modified(|v| std::mem::replace(v, up) != up);
        }
    };
    if signaling_url.starts_with("ws://")
        && !signaling_url.contains("localhost")
        && !signaling_url.contains("127.0.0.1")
    {
        tracing::warn!(
            "⚠ Connecting to signaling server over unencrypted ws:// — \
             use wss:// in production. Passwords and metadata are visible to network observers."
        );
    }
    // Reconnect loop: keep the agent registered through transient drops
    // (network blips, server/nginx restarts). Without this a single disconnect
    // would silently de-register the agent until the app restarted.
    let mut backoff_secs = 1u64;
    let mut first = true;
    'reconnect: loop {
        if !first {
            set_connected(false);
            tokio::time::sleep(std::time::Duration::from_secs(backoff_secs)).await;
        }
        first = false;

        let (mut write, mut read) = match connect_async(signaling_url).await {
            Ok((stream, _)) => stream.split(),
            Err(e) => {
                tracing::warn!("Signaling connect failed: {} — retry in {}s", e, backoff_secs);
                backoff_secs = (backoff_secs * 2).min(15);
                continue 'reconnect;
            }
        };

        let register = SignalingMessage::Register {
            peer_id: peer_id.to_string(),
            password_hash: host.password.password_hash.clone(),
            hmac_key: host.password.hmac_key.clone(),
            temporary_password_hash: host.temporary.as_ref().map(|t| t.password_hash.clone()),
            temporary_hmac_key: host.temporary.as_ref().map(|t| t.hmac_key.clone()),
        };
        if let Err(e) = write
            .send(Message::Text(serde_json::to_string(&register)?))
            .await
        {
            tracing::warn!("Register send failed: {} — retry", e);
            backoff_secs = (backoff_secs * 2).min(15);
            continue 'reconnect;
        }
        // Registration only counts once the server acks it with `registered`.
        // Logging success here (before any ack) used to report a healthy agent
        // that the server had in fact rejected — see the Registered/Error arms.
        tracing::debug!("Sent registration for peer_id={} — awaiting ack", peer_id);

        // Keepalive: ping the server every 30s so an idle connection isn't dropped
        // by a NAT/firewall idle timeout. A dropped idle socket leaves the host
        // unable to receive connection requests until the agent reconnects.
        let mut keepalive = tokio::time::interval(std::time::Duration::from_secs(30));
        keepalive.tick().await; // consume the immediate first tick

        loop {
            tokio::select! {
                _ = keepalive.tick() => {
                    if let Err(e) = write.send(Message::Ping(Vec::new())).await {
                        tracing::warn!("Signaling keepalive ping failed: {} — reconnecting", e);
                        continue 'reconnect;
                    }
                }
                msg = read.next() => match msg {
                    Some(Ok(Message::Text(text))) => {
                        match serde_json::from_str::<SignalingMessage>(&text) {
                            Ok(SignalingMessage::Registered { peer_id: acked, takes_temporary }) => {
                                tracing::info!("Registered with signaling server, peer_id={}", acked);
                                backoff_secs = 1; // confirmed — reset after a good registration
                                set_connected(true);
                                if let Some(tx) = &host.temporary_works {
                                    tx.send_replace(takes_temporary);
                                }
                            }
                            Ok(SignalingMessage::Error { code }) if code == "peer_id_in_use" => {
                                // The server still holds a registration for this
                                // peer_id, so we are NOT registered: viewers can
                                // never reach us and are authenticated against the
                                // stale record instead. Idling here would look
                                // healthy while being permanently unreachable, so
                                // drop the socket and retry until the slot frees.
                                tracing::warn!(
                                    "Registration rejected — peer_id {} already in use on the server; retry in {}s",
                                    peer_id,
                                    backoff_secs
                                );
                                backoff_secs = (backoff_secs * 2).min(15);
                                continue 'reconnect;
                            }
                            Ok(parsed) => {
                                if to_webrtc.send(parsed).await.is_err() {
                                    return Ok(()); // WebRTC side dropped — shut down
                                }
                            }
                            Err(e) => {
                                tracing::warn!("Ignoring unrecognised signaling message: {}", e);
                            }
                        }
                    }
                    Some(Ok(_)) => {} // Ping/Pong/Binary/Close — ignore
                    Some(Err(e)) => {
                        tracing::warn!("Signaling read error: {} — reconnecting", e);
                        continue 'reconnect;
                    }
                    None => {
                        tracing::info!("Signaling server closed connection — reconnecting");
                        continue 'reconnect;
                    }
                },
                msg = from_webrtc.recv() => match msg {
                    Some(msg) => {
                        if let Err(e) = write
                            .send(Message::Text(serde_json::to_string(&msg)?))
                            .await
                        {
                            tracing::warn!("Signaling write error: {} — reconnecting", e);
                            continue 'reconnect;
                        }
                    }
                    None => return Ok(()), // All WebRTC senders dropped — shut down
                },
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_register_message() {
        let msg = SignalingMessage::Register {
            peer_id: "123456789".into(),
            password_hash: "hash".into(),
            hmac_key: "deadbeef".into(),
            temporary_password_hash: None,
            temporary_hmac_key: None,
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"type\":\"register\""));
        assert!(json.contains("\"peer_id\":\"123456789\""));
        // A host with one password says nothing of another.
        assert!(!json.contains("temporary"));
    }

    #[test]
    fn deserializes_viewer_joined() {
        let json = r#"{"type":"viewer_joined","viewer_id":"abc-123"}"#;
        let msg: SignalingMessage = serde_json::from_str(json).unwrap();
        assert!(matches!(msg, SignalingMessage::ViewerJoined { .. }));
    }

    #[test]
    fn deserializes_viewer_pending() {
        let json = r#"{"type":"viewer_pending","viewer_id":"abc","remote_ip":"1.2.3.4"}"#;
        let msg: SignalingMessage = serde_json::from_str(json).unwrap();
        assert!(matches!(msg, SignalingMessage::ViewerPending { .. }));
    }

    #[test]
    fn says_which_password_was_used_only_when_the_server_does() {
        use crate::permissions::PasswordKind;
        let kind = |extra: &str| {
            let json = format!(r#"{{"type":"viewer_pending","viewer_id":"a","remote_ip":"192.0.2.4"{extra}}}"#);
            match serde_json::from_str(&json).unwrap() {
                SignalingMessage::ViewerPending { password_kind, .. } => password_kind,
                other => panic!("{other:?}"),
            }
        };
        assert_eq!(kind(""), None);
        assert_eq!(kind(r#","password_kind":"generated""#), Some(PasswordKind::Generated));
        assert_eq!(kind(r#","password_kind":"permanent""#), Some(PasswordKind::Permanent));
    }

    #[test]
    fn an_older_server_does_not_take_the_temporary_password() {
        let old: SignalingMessage = serde_json::from_str(r#"{"type":"registered","peer_id":"1"}"#).unwrap();
        assert!(matches!(old, SignalingMessage::Registered { takes_temporary: false, .. }));
    }

    #[test]
    fn serializes_approve_message() {
        let msg = SignalingMessage::Approve {
            viewer_id: "abc".into(),
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"type\":\"approve\""));
    }

    #[test]
    fn serializes_display_list_message() {
        use crate::capture::DisplayInfo;
        let msg = SignalingMessage::DisplayList {
            displays: vec![DisplayInfo {
                index: 0,
                width: 1920,
                height: 1080,
                is_primary: true,
            }],
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert!(json.contains("\"type\":\"display_list\""));
    }

    #[test]
    fn deserializes_switch_display() {
        let json = r#"{"type":"switch_display","index":1}"#;
        let msg: SignalingMessage = serde_json::from_str(json).unwrap();
        assert!(matches!(msg, SignalingMessage::SwitchDisplay { index: 1 }));
    }

    #[test]
    fn capabilities_serializes_to_the_shape_the_viewers_parse() {
        let msg = SignalingMessage::Capabilities {
            input: true,
            file_transfer: false,
            terminal: true,
            profile: crate::config::PermissionProfile::Attended,
            clipboard: false,
            audio: false,
            ctrl_alt_del: true,
            own_pointer: true,
            os: None,
        };
        let v: serde_json::Value = serde_json::to_value(&msg).unwrap();
        assert_eq!(v["type"], "capabilities");
        assert_eq!(v["input"], true);
        assert_eq!(v["file_transfer"], false);
        assert_eq!(v["terminal"], true);
        assert_eq!(v["profile"], "attended");
        assert_eq!(v["clipboard"], false);
        assert_eq!(v["audio"], false);
        assert_eq!(v["ctrl_alt_del"], true);
        assert_eq!(v["own_pointer"], true);
        assert!(v.get("os").is_none(), "unknown is left out, not null");
    }

    #[test]
    fn audio_is_announced_by_name_and_absent_reads_as_off() {
        let msg = SignalingMessage::Capabilities {
            input: false,
            file_transfer: false,
            terminal: false,
            profile: crate::config::PermissionProfile::Unattended,
            clipboard: false,
            audio: true,
            ctrl_alt_del: true,
            own_pointer: true,
            os: None,
        };
        let v: serde_json::Value = serde_json::to_value(&msg).unwrap();
        assert_eq!(v["audio"], true);

        // What an agent older than host audio sends.
        let old = r#"{"type":"capabilities","input":true,"file_transfer":true,
                      "terminal":true,"profile":"unattended","clipboard":true}"#;
        match serde_json::from_str::<SignalingMessage>(old).unwrap() {
            SignalingMessage::Capabilities { audio, .. } => assert!(!audio),
            other => panic!("parsed as {other:?}"),
        }
    }

    #[test]
    fn the_unattended_profile_is_named_in_snake_case() {
        let msg = SignalingMessage::Capabilities {
            input: true,
            file_transfer: true,
            terminal: true,
            profile: crate::config::PermissionProfile::Unattended,
            clipboard: true,
            audio: false,
            ctrl_alt_del: true,
            own_pointer: true,
            os: None,
        };
        let v: serde_json::Value = serde_json::to_value(&msg).unwrap();
        assert_eq!(v["profile"], "unattended");
        assert_eq!(v["clipboard"], true);
    }
}
