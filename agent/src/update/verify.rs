//! Ed25519 signature verification for downloaded agent binaries.

use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, VerifyingKey};

use super::pubkeys::PEERDESK_AGENT_PUBKEYS;

/// Trusted public keys: build-time `PEERDESK_AGENT_PUBKEYS` (comma-separated base64) when set
/// and non-blank, else the compiled-in constant. Entries that are not valid 32-byte base64 keys
/// are skipped.
pub fn trusted_keys() -> Vec<[u8; 32]> {
    parse_keys(select_key_source(option_env!("PEERDESK_AGENT_PUBKEYS")))
}

/// The key list to use: the build-time override unless it is unset or only whitespace (an
/// empty `PEERDESK_AGENT_PUBKEYS=` in a build script must not leave the agent trusting nothing).
fn select_key_source(env: Option<&'static str>) -> &'static str {
    match env {
        Some(v) if !v.trim().is_empty() => v,
        _ => PEERDESK_AGENT_PUBKEYS,
    }
}

fn parse_keys(raw: &str) -> Vec<[u8; 32]> {
    raw.split(',')
        .filter_map(|k| STANDARD.decode(k.trim()).ok())
        .filter_map(|b| <[u8; 32]>::try_from(b).ok())
        .collect()
}

/// True if `sig_text` (base64 of the raw 64-byte signature) is valid over `bytes` for any key.
pub fn verify(bytes: &[u8], sig_text: &str, keys: &[[u8; 32]]) -> bool {
    let Ok(raw) = STANDARD.decode(sig_text.trim()) else {
        return false;
    };
    let Ok(sig) = Signature::from_slice(&raw) else {
        return false;
    };
    keys.iter().any(|k| {
        VerifyingKey::from_bytes(k)
            .map(|vk| vk.verify_strict(bytes, &sig).is_ok())
            .unwrap_or(false)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use ed25519_dalek::{Signer, SigningKey};

    fn key(seed: u8) -> SigningKey {
        SigningKey::from_bytes(&[seed; 32])
    }
    fn sign(k: &SigningKey, data: &[u8]) -> String {
        STANDARD.encode(k.sign(data).to_bytes())
    }
    fn pk(k: &SigningKey) -> [u8; 32] {
        k.verifying_key().to_bytes()
    }

    #[test]
    fn valid_signature_verifies() {
        let k = key(7);
        assert!(verify(b"hello", &sign(&k, b"hello"), &[pk(&k)]));
    }

    #[test]
    fn flipped_byte_fails() {
        let k = key(7);
        let s = sign(&k, b"hello");
        assert!(!verify(b"hellp", &s, &[pk(&k)]));
    }

    #[test]
    fn other_key_fails() {
        let s = sign(&key(7), b"hello");
        assert!(!verify(b"hello", &s, &[pk(&key(8))]));
    }

    #[test]
    fn empty_and_garbage_sig_fail() {
        let k = key(7);
        assert!(!verify(b"hello", "", &[pk(&k)]));
        assert!(!verify(b"hello", "not base64!!", &[pk(&k)]));
        assert!(!verify(b"hello", "AAAA", &[pk(&k)]));
        assert!(!verify(b"hello", &sign(&k, b"hello"), &[]));
    }

    #[test]
    fn any_key_in_list_matches() {
        let k = key(7);
        let keys = [pk(&key(9)), [0u8; 32], pk(&k)];
        assert!(verify(b"hello", &sign(&k, b"hello"), &keys));
    }

    #[test]
    fn trailing_newline_accepted() {
        let k = key(7);
        let s = format!("{}\n", sign(&k, b"hello"));
        assert!(verify(b"hello", &s, &[pk(&k)]));
        let s = format!("  {}\r\n", sign(&k, b"hello"));
        assert!(verify(b"hello", &s, &[pk(&k)]));
    }

    #[test]
    fn openssl_interop_fixture() {
        // Signed with: openssl pkeyutl -sign -rawin -inkey throwaway.pem (private key not kept).
        let pubkey: [u8; 32] = STANDARD
            .decode("0ruCfQhOKkQ/cIGGYS/EpesHs9GDDexIeHnmUYCzdz4=")
            .unwrap()
            .try_into()
            .unwrap();
        let sig = "C8E+yjyH+QARIcT+mT/z/99ODmKkvgBJ63JWeabmEeDjNLrl0xPFaiswx2Za2A/+HJbFYELDfJeFiqbrUmlWDg==";
        assert!(verify(b"peerdesk-agent-fixture-bytes", sig, &[pubkey]));
        assert!(!verify(b"peerdesk-agent-fixture-bytez", sig, &[pubkey]));
    }

    #[test]
    fn default_trusted_keys_parse() {
        assert!(!trusted_keys().is_empty());
        assert!(!parse_keys(PEERDESK_AGENT_PUBKEYS).is_empty());
    }

    #[test]
    fn blank_env_falls_back_to_constant() {
        assert_eq!(select_key_source(None), PEERDESK_AGENT_PUBKEYS);
        assert_eq!(select_key_source(Some("")), PEERDESK_AGENT_PUBKEYS);
        assert_eq!(select_key_source(Some("  \n\t ")), PEERDESK_AGENT_PUBKEYS);
        let other = "0ruCfQhOKkQ/cIGGYS/EpesHs9GDDexIeHnmUYCzdz4=";
        assert_eq!(select_key_source(Some(other)), other);
    }

    #[test]
    fn parse_keys_skips_invalid_entries() {
        let a = STANDARD.encode(pk(&key(1)));
        let b = STANDARD.encode(pk(&key(2)));
        let raw = format!(" {a} ,not-base64,AAAA,{b},");
        assert_eq!(parse_keys(&raw), vec![pk(&key(1)), pk(&key(2))]);
        assert!(parse_keys("").is_empty());
    }
}
