// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TerminalStage } from './TerminalStage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The session's terminal channel, as far as the shell uses it. */
class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = 'open';
  binaryType: BinaryType = 'blob';
  sent: string[] = [];
  send(d: string) { this.sent.push(d); }
}

let root: Root | null = null;
let box: HTMLDivElement | null = null;
const t = (k: string) => k;

function show(channel: FakeChannel | null, allowed = true) {
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
  act(() => { root!.render(<TerminalStage t={t} channel={channel as unknown as RTCDataChannel} allowed={allowed} />); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  box?.remove();
  root = null;
  box = null;
});

describe('TerminalStage', () => {
  it('tells the host the size of the shell as soon as it is shown', () => {
    const channel = new FakeChannel();
    show(channel);
    const sizes = channel.sent.map(m => JSON.parse(m) as { type: string; cols: number; rows: number });
    expect(sizes.length).toBeGreaterThan(0);
    expect(sizes[0].type).toBe('resize');
    expect(sizes[0].cols).toBeGreaterThan(0);
    expect(sizes[0].rows).toBeGreaterThan(0);
    // Bytes from the host, not text.
    expect(channel.binaryType).toBe('arraybuffer');
  });

  it('waits for a channel that is still opening before giving its size', () => {
    const channel = new FakeChannel();
    channel.readyState = 'connecting';
    show(channel);
    expect(channel.sent).toEqual([]);
    act(() => { channel.dispatchEvent(new Event('open')); });
    expect(JSON.parse(channel.sent[0]).type).toBe('resize');
  });

  it('says why there is no shell when the host turned it off', () => {
    show(new FakeChannel(), false);
    expect(box!.querySelector('[data-testid="terminal-view"]')).toBeNull();
    expect(box!.textContent).toContain('viewer:terminal.disabledTitle');
  });
});
