//! Compiled-in public keys that agent binaries must be signed with.

/// Comma-separated base64 (standard, padded) raw 32-byte Ed25519 public keys.
///
/// This is the PeerDesk release key: CI signs every published agent asset with
/// the matching private key (GitHub secret `AGENT_SIGNING_KEY`) and writes the
/// signature next to it as `<asset>.sig`. A build that sets
/// `PEERDESK_AGENT_PUBKEYS` (the self-hosted builder does, with the operator's
/// own key) trusts those keys instead of this constant.
///
/// Rotation: ship a release whose constant lists the new key alongside the old
/// one (`"<old>,<new>"`), keep signing with the old key until that release has
/// reached the installed agents, and only then sign with the new key and drop
/// the old one from this list.
pub const PEERDESK_AGENT_PUBKEYS: &str = "cGTzGNokMAx5pwOnNBu9GxV8W0bD+5Drgt3g03+Ye+c=";
