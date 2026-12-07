import { describe, it, expect } from 'vitest';
import {
  CHUNK_UNITS, MAX_CHUNKS, MAX_TEXT_BYTES, Reassembler, encodeText, encodeTooLarge, formatBytes, utf8Length,
  type Received,
} from './protocol';

function reassemble(msgs: string[]): Received {
  const r = new Reassembler();
  let last: Received = { kind: 'pending' };
  for (const m of msgs) last = r.push(m);
  return last;
}

describe('clipboard wire format', () => {
  it('matches the agent byte for byte', () => {
    // agent/src/clipboard/protocol.rs pins the same two strings.
    expect(encodeText(7, 'hello')).toEqual(['{"type":"text","id":7,"seq":0,"total":1,"data":"hello"}']);
    expect(encodeTooLarge(2_000_000)).toBe('{"type":"too_large","size":2000000}');
  });

  it('round-trips a long text through chunks', () => {
    const text = 'abcdefghij'.repeat(10_000);
    const msgs = encodeText(1, text);
    expect(msgs.length).toBe(Math.ceil(text.length / CHUNK_UNITS));
    expect(reassemble(msgs)).toEqual({ kind: 'text', text });
  });

  it('never splits a surrogate pair', () => {
    // An emoji is two UTF-16 units; offset by one so a boundary lands inside one.
    const text = 'x' + '😀'.repeat(CHUNK_UNITS);
    const msgs = encodeText(2, text);
    for (const m of msgs) {
      const data: string = JSON.parse(m).data;
      const last = data.charCodeAt(data.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
    expect(reassemble(msgs)).toEqual({ kind: 'text', text });
  });

  it('keeps every chunk under the 64 KiB SCTP limit, even fully escaped', () => {
    for (const m of encodeText(3, '\u0001'.repeat(CHUNK_UNITS * 3))) {
      expect(utf8Length(m)).toBeLessThan(64 * 1024);
    }
    for (const m of encodeText(4, '\u021b'.repeat(CHUNK_UNITS * 3))) {
      expect(utf8Length(m)).toBeLessThan(64 * 1024);
    }
  });

  it('accepts a text at the cap and refuses one over it', () => {
    const at = 'x'.repeat(MAX_TEXT_BYTES);
    expect(reassemble(encodeText(5, at))).toEqual({ kind: 'text', text: at });
    const over = 'x'.repeat(MAX_TEXT_BYTES + 1);
    expect(reassemble(encodeText(6, over))).toEqual({ kind: 'too_large', size: MAX_TEXT_BYTES + 1 });
  });

  it('measures the cap in UTF-8 bytes, like the agent', () => {
    // 3 bytes each: under the cap in UTF-16 units, over it in bytes.
    const text = '€'.repeat(Math.floor(MAX_TEXT_BYTES / 3) + 1);
    expect(reassemble(encodeText(7, text)).kind).toBe('too_large');
  });

  it('reports a too_large notice', () => {
    expect(reassemble([encodeTooLarge(5_000_000)])).toEqual({ kind: 'too_large', size: 5_000_000 });
  });

  it('refuses too many chunks before buffering any', () => {
    const m = JSON.stringify({ type: 'text', id: 1, seq: 0, total: MAX_CHUNKS + 1, data: 'a' });
    expect(reassemble([m])).toEqual({ kind: 'pending' });
  });

  it('abandons a text with a gap, and drops a chunk with no start', () => {
    const msgs = encodeText(8, 'y'.repeat(CHUNK_UNITS * 3));
    expect(reassemble([msgs[0], msgs[2]])).toEqual({ kind: 'pending' });
    expect(reassemble(msgs.slice(1))).toEqual({ kind: 'pending' });
  });

  it('lets a new text replace an unfinished one', () => {
    const long = encodeText(9, 'z'.repeat(CHUNK_UNITS * 2));
    expect(reassemble([long[0], ...encodeText(10, 'fresh')])).toEqual({ kind: 'text', text: 'fresh' });
  });

  it('ignores garbage, binary data and the old raw-text format', () => {
    const r = new Reassembler();
    expect(r.push('not json')).toEqual({ kind: 'pending' });
    expect(r.push('{"type":"unknown"}')).toEqual({ kind: 'pending' });
    expect(r.push('{"type":"text","id":"x","seq":0,"total":1,"data":"a"}')).toEqual({ kind: 'pending' });
    expect(r.push(new ArrayBuffer(4))).toEqual({ kind: 'pending' });
    expect(r.push('42')).toEqual({ kind: 'pending' });
  });

  it('formats sizes for the cap messages', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(MAX_TEXT_BYTES)).toBe('1.0 MB');
  });
});
