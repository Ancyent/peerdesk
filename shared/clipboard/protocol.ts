// Wire format of the `clipboard` data channel, shared by the web and desktop
// viewers. The agent implements the same format in
// agent/src/clipboard/protocol.rs; both sides pin the exact JSON in tests.
//
//   {"type":"text","id":7,"seq":0,"total":2,"data":"first part"}
//   {"type":"too_large","size":2000000}
//
// Text is split into chunks because webrtc-rs (the agent) refuses SCTP
// messages above 64 KiB, and a browser assumes the same limit for a peer that
// does not advertise one. A chunk holds at most CHUNK_UNITS UTF-16 code units:
// at most 24 KiB of UTF-8, or 48 KiB if every character is a JSON-escaped
// control character -- under the limit either way.

/** Largest clipboard text either side sends or accepts, in UTF-8 bytes. */
export const MAX_TEXT_BYTES = 1024 * 1024;

/** Largest chunk, in UTF-16 code units. */
export const CHUNK_UNITS = 8 * 1024;

/** Most chunks one text may arrive in (same limit as the agent). */
export const MAX_CHUNKS = 256;

const encoder = new TextEncoder();

/** UTF-8 size of `text`: what the cap is measured in on both sides. */
export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

function splitUnits(text: string, max: number): string[] {
  if (text.length === 0) return [''];
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + max, text.length);
    // Never split a surrogate pair: the agent decodes each chunk on its own.
    if (end < text.length) {
      const c = text.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end -= 1;
    }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

/** The messages that carry `text`, all tagged with `id`. */
export function encodeText(id: number, text: string): string[] {
  const pieces = splitUnits(text, CHUNK_UNITS);
  return pieces.map((data, seq) =>
    JSON.stringify({ type: 'text', id, seq, total: pieces.length, data }),
  );
}

export function encodeTooLarge(size: number): string {
  return JSON.stringify({ type: 'too_large', size });
}

export type Received =
  | { kind: 'text'; text: string }
  | { kind: 'too_large'; size: number }
  | { kind: 'pending' };

interface Partial {
  id: number;
  total: number;
  next: number;
  parts: string[];
  bytes: number;
}

const PENDING: Received = { kind: 'pending' };

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;

/**
 * Puts chunked texts back together. The channel is ordered and reliable, so
 * the chunks of one text arrive in sequence; anything else (a gap, a foreign
 * id, a chunk with no start) abandons the partial text instead of guessing.
 */
export class Reassembler {
  private partial: Partial | null = null;

  push(raw: unknown): Received {
    if (typeof raw !== 'string') return PENDING;
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return PENDING;
      msg = parsed as Record<string, unknown>;
    } catch {
      return PENDING;
    }
    if (msg.type === 'too_large' && isCount(msg.size)) {
      this.partial = null;
      return { kind: 'too_large', size: msg.size };
    }
    if (msg.type !== 'text') return PENDING;
    const { id, seq, total, data } = msg;
    if (!isCount(id) || !isCount(seq) || !isCount(total) || typeof data !== 'string') return PENDING;
    if (total === 0 || total > MAX_CHUNKS || seq >= total) {
      this.partial = null;
      return PENDING;
    }
    if (seq === 0) this.partial = { id, total, next: 0, parts: [], bytes: 0 };
    const p = this.partial;
    if (!p) return PENDING;
    if (p.id !== id || p.total !== total || p.next !== seq) {
      this.partial = null;
      return PENDING;
    }
    p.bytes += utf8Length(data);
    if (p.bytes > MAX_TEXT_BYTES) {
      this.partial = null;
      return { kind: 'too_large', size: p.bytes };
    }
    p.parts.push(data);
    p.next += 1;
    if (p.next < p.total) return PENDING;
    this.partial = null;
    return { kind: 'text', text: p.parts.join('') };
  }
}

/** "1.4 MB"-style size for messages about the cap. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
