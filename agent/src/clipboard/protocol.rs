//! Wire format of the `clipboard` data channel.
//!
//! Every message is a JSON text message. Clipboard text is sent as one or more
//! `text` chunks sharing an `id`:
//!
//! ```json
//! {"type":"text","id":7,"seq":0,"total":2,"data":"first part"}
//! {"type":"text","id":7,"seq":1,"total":2,"data":"second part"}
//! ```
//!
//! Chunking exists because webrtc-rs refuses outbound SCTP messages above
//! 64 KiB and browsers assume the same limit for a peer that does not
//! advertise one. A chunk carries at most [`CHUNK_BYTES`] of UTF-8, so even a
//! chunk made entirely of control characters (6 bytes each once JSON-escaped)
//! stays under that limit.
//!
//! A side whose clipboard holds more than [`MAX_TEXT_BYTES`] does not send it;
//! it sends `{"type":"too_large","size":<bytes>}` so the other side can say
//! why nothing arrived. The same cap is enforced on receive.
//!
//! The web and desktop viewers implement the same format in
//! `shared/clipboard/protocol.ts`; the two are kept in step by tests on both
//! sides that pin the exact JSON.

use serde::{Deserialize, Serialize};

/// Largest clipboard text either side sends or accepts, in UTF-8 bytes.
pub const MAX_TEXT_BYTES: usize = 1024 * 1024;

/// Largest UTF-8 payload of one chunk.
pub const CHUNK_BYTES: usize = 8 * 1024;

/// Most chunks one text may be split into. A conforming sender needs at most
/// `MAX_TEXT_BYTES / CHUNK_BYTES` (128); the slack tolerates a sender that
/// splits a little finer, and anything beyond it is refused before buffering.
pub const MAX_CHUNKS: u32 = 256;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClipMessage {
    Text { id: u32, seq: u32, total: u32, data: String },
    TooLarge { size: u64 },
}

/// Splits `text` into the JSON messages that carry it, all tagged with `id`.
/// Empty text is one empty chunk, so "the clipboard was emptied" is sendable,
/// although the sync loop never sends it.
pub fn encode_text(id: u32, text: &str) -> Vec<String> {
    let pieces = split_utf8(text, CHUNK_BYTES);
    let total = pieces.len() as u32;
    pieces
        .into_iter()
        .enumerate()
        .map(|(seq, data)| {
            serde_json::to_string(&ClipMessage::Text {
                id,
                seq: seq as u32,
                total,
                data: data.to_string(),
            })
            .expect("a clipboard chunk always serializes")
        })
        .collect()
}

pub fn encode_too_large(size: usize) -> String {
    serde_json::to_string(&ClipMessage::TooLarge { size: size as u64 })
        .expect("a too_large notice always serializes")
}

/// Splits on char boundaries into pieces of at most `max` bytes (a single
/// char longer than `max` — impossible for `max >= 4` — would get its own
/// piece).
fn split_utf8(text: &str, max: usize) -> Vec<&str> {
    if text.is_empty() {
        return vec![""];
    }
    let mut out = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let mut end = rest.len().min(max);
        while end > 0 && !rest.is_char_boundary(end) {
            end -= 1;
        }
        if end == 0 {
            end = rest.chars().next().map(char::len_utf8).unwrap_or(rest.len());
        }
        out.push(&rest[..end]);
        rest = &rest[end..];
    }
    out
}

/// What one incoming message amounted to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Received {
    /// A complete clipboard text.
    Text(String),
    /// The peer's clipboard (or the text being reassembled) is over the cap.
    TooLarge(u64),
    /// A chunk was buffered, or the message was malformed and dropped.
    Pending,
}

/// Puts chunked texts back together. The channel is ordered and reliable, so
/// chunks of one text arrive in sequence; anything else (a gap, a foreign id,
/// a chunk with no start) abandons the partial text rather than guessing.
#[derive(Debug, Default)]
pub struct Reassembler {
    partial: Option<Partial>,
}

#[derive(Debug)]
struct Partial {
    id: u32,
    total: u32,
    next: u32,
    buf: String,
}

impl Reassembler {
    pub fn push(&mut self, raw: &str) -> Received {
        let msg = match serde_json::from_str::<ClipMessage>(raw) {
            Ok(m) => m,
            Err(_) => return Received::Pending,
        };
        match msg {
            ClipMessage::TooLarge { size } => {
                self.partial = None;
                Received::TooLarge(size)
            }
            ClipMessage::Text { id, seq, total, data } => self.push_chunk(id, seq, total, data),
        }
    }

    fn push_chunk(&mut self, id: u32, seq: u32, total: u32, data: String) -> Received {
        if total == 0 || total > MAX_CHUNKS || seq >= total {
            self.partial = None;
            return Received::Pending;
        }
        if seq == 0 {
            self.partial = Some(Partial { id, total, next: 0, buf: String::new() });
        }
        let Some(p) = self.partial.as_mut() else {
            return Received::Pending;
        };
        if p.id != id || p.total != total || p.next != seq {
            self.partial = None;
            return Received::Pending;
        }
        if p.buf.len() + data.len() > MAX_TEXT_BYTES {
            let size = (p.buf.len() + data.len()) as u64;
            self.partial = None;
            return Received::TooLarge(size);
        }
        p.buf.push_str(&data);
        p.next += 1;
        if p.next == p.total {
            let done = self.partial.take().expect("partial is set");
            Received::Text(done.buf)
        } else {
            Received::Pending
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reassemble(msgs: &[String]) -> Received {
        let mut r = Reassembler::default();
        let mut last = Received::Pending;
        for m in msgs {
            last = r.push(m);
        }
        last
    }

    #[test]
    fn a_short_text_is_one_chunk_with_the_shared_wire_format() {
        // Pinned byte for byte: shared/clipboard/protocol.test.ts pins the
        // same string, so the agent and both viewers agree on the format.
        let msgs = encode_text(7, "hello");
        assert_eq!(msgs, vec![r#"{"type":"text","id":7,"seq":0,"total":1,"data":"hello"}"#]);
    }

    #[test]
    fn the_too_large_notice_has_the_shared_wire_format() {
        assert_eq!(encode_too_large(2_000_000), r#"{"type":"too_large","size":2000000}"#);
    }

    #[test]
    fn a_long_text_round_trips_through_chunks() {
        let text = "abcdefghij".repeat(10_000); // 100 KB
        let msgs = encode_text(1, &text);
        assert_eq!(msgs.len(), (100_000 + CHUNK_BYTES - 1) / CHUNK_BYTES);
        assert_eq!(reassemble(&msgs), Received::Text(text));
    }

    #[test]
    fn chunks_never_split_a_multibyte_char() {
        // 3-byte chars do not divide CHUNK_BYTES evenly.
        let text = "\u{103}\u{ee}\u{219}\u{21b}\u{e2}\u{20ac}".repeat(5_000);
        let msgs = encode_text(2, &text);
        assert!(msgs.len() > 1);
        assert_eq!(reassemble(&msgs), Received::Text(text));
    }

    #[test]
    fn every_chunk_fits_the_sctp_message_limit_even_when_fully_escaped() {
        // Control characters are escaped as \u00XX: six bytes on the wire per
        // byte of text, the worst case for the encoded size.
        let text = "\u{1}".repeat(CHUNK_BYTES * 3);
        for m in encode_text(3, &text) {
            assert!(m.len() < 64 * 1024, "chunk is {} bytes", m.len());
        }
    }

    #[test]
    fn a_text_at_the_cap_is_accepted() {
        let text = "x".repeat(MAX_TEXT_BYTES);
        assert_eq!(reassemble(&encode_text(4, &text)), Received::Text(text));
    }

    #[test]
    fn a_text_over_the_cap_is_refused_on_receive() {
        let text = "x".repeat(MAX_TEXT_BYTES + 1);
        assert_eq!(
            reassemble(&encode_text(5, &text)),
            Received::TooLarge((MAX_TEXT_BYTES + 1) as u64)
        );
    }

    #[test]
    fn a_too_large_notice_is_reported() {
        assert_eq!(reassemble(&[encode_too_large(5_000_000)]), Received::TooLarge(5_000_000));
    }

    #[test]
    fn too_many_chunks_are_refused_before_buffering() {
        let m = format!(
            r#"{{"type":"text","id":1,"seq":0,"total":{},"data":"a"}}"#,
            MAX_CHUNKS + 1
        );
        assert_eq!(reassemble(&[m]), Received::Pending);
    }

    #[test]
    fn a_gap_abandons_the_partial_text() {
        let msgs = encode_text(6, &"y".repeat(CHUNK_BYTES * 3));
        let with_gap = vec![msgs[0].clone(), msgs[2].clone()];
        assert_eq!(reassemble(&with_gap), Received::Pending);
    }

    #[test]
    fn a_new_text_replaces_an_unfinished_one() {
        let long = encode_text(8, &"z".repeat(CHUNK_BYTES * 2));
        let short = encode_text(9, "fresh");
        let msgs = vec![long[0].clone(), short[0].clone()];
        assert_eq!(reassemble(&msgs), Received::Text("fresh".into()));
    }

    #[test]
    fn a_chunk_with_no_start_is_dropped() {
        let msgs = encode_text(10, &"w".repeat(CHUNK_BYTES * 2));
        assert_eq!(reassemble(&msgs[1..]), Received::Pending);
    }

    #[test]
    fn garbage_is_ignored() {
        let mut r = Reassembler::default();
        assert_eq!(r.push("not json"), Received::Pending);
        assert_eq!(r.push(r#"{"type":"unknown"}"#), Received::Pending);
        assert_eq!(r.push("plain clipboard text from an old viewer"), Received::Pending);
    }

    #[test]
    fn the_empty_text_is_one_empty_chunk() {
        let msgs = encode_text(11, "");
        assert_eq!(msgs.len(), 1);
        assert_eq!(reassemble(&msgs), Received::Text(String::new()));
    }
}
