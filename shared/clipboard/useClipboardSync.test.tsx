// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useClipboardSync, type ClipboardSync, type LocalClipboard, type ReadAccess } from './useClipboardSync';
import { Reassembler, encodeText, encodeTooLarge } from './protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeLocal implements LocalClipboard {
  text = '';
  access: ReadAccess = 'granted';
  failWrites = false;
  writes: string[] = [];
  reads = 0;
  readText = vi.fn(async () => { this.reads++; return this.text; });
  writeText = vi.fn(async (t: string) => {
    if (this.failWrites) throw new Error('Document is not focused');
    this.text = t;
    this.writes.push(t);
  });
  readAccess = vi.fn(async () => this.access);
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let sync: ClipboardSync;
let sentTexts: string[];
let sentRaw: string[];

function mount(local: FakeLocal, enabled = true, pollMs?: number) {
  sentTexts = [];
  sentRaw = [];
  const r = new Reassembler();
  const send = (msgs: string[]) => {
    for (const m of msgs) {
      sentRaw.push(m);
      const got = r.push(m);
      if (got.kind === 'text') sentTexts.push(got.text);
    }
    return true;
  };
  function Harness({ on }: { on: boolean }) {
    sync = useClipboardSync({ enabled: on, send, local, pollMs });
    return null;
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<Harness on={enabled} />); });
  return (on: boolean) => act(() => { root!.render(<Harness on={on} />); });
}

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

beforeEach(() => {
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('useClipboardSync', () => {
  it('writes host text to the local clipboard and does not send it back', async () => {
    const local = new FakeLocal();
    local.text = 'local before';
    mount(local);
    await flush();
    expect(sentTexts).toEqual(['local before']); // pushed on connect

    for (const m of encodeText(1, 'copied on host')) act(() => sync.receive(m));
    await flush();
    expect(local.writes).toEqual(['copied on host']);
    expect(sync.remoteText).toBe('copied on host');
    expect(sync.pendingWrite).toBe(false);

    await act(async () => { await sync.syncLocal(); });
    expect(sentTexts).toEqual(['local before']);
  });

  it('sends a local change on focus', async () => {
    const local = new FakeLocal();
    mount(local);
    await flush();
    local.text = 'copied in another app';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(sentTexts).toEqual(['copied in another app']);
  });

  it('polls while focused when a poll interval is given', async () => {
    vi.useFakeTimers();
    const local = new FakeLocal();
    mount(local, true, 1000);
    await flush();
    local.text = 'polled';
    await act(async () => { vi.advanceTimersByTime(1000); });
    await flush();
    expect(sentTexts).toEqual(['polled']);
  });

  it('never reads without access on its own, so it never prompts out of the blue', async () => {
    const local = new FakeLocal();
    local.access = 'prompt';
    local.text = 'secret';
    mount(local, true, 1000);
    await flush();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(local.reads).toBe(0);
    expect(sentTexts).toEqual([]);
    expect(sync.access).toBe('prompt');
  });

  it('asks on the first paste shortcut, where the user wants their clipboard over there', async () => {
    const local = new FakeLocal();
    local.access = 'prompt';
    local.text = 'to paste';
    mount(local);
    await flush();
    local.access = 'granted'; // the user accepts the browser's prompt
    await act(async () => { await sync.beforePaste(); });
    expect(local.reads).toBeGreaterThanOrEqual(1);
    expect(sentTexts).toEqual(['to paste']);
    expect(sync.access).toBe('granted');
  });

  it('does not try to read on paste where the browser cannot or will not', async () => {
    for (const access of ['denied', 'unsupported'] as const) {
      const local = new FakeLocal();
      local.access = access;
      mount(local);
      await flush();
      await act(async () => { await sync.beforePaste(); });
      expect(local.reads).toBe(0);
      act(() => { root?.unmount(); });
      root = null;
    }
  });

  it('does not hold a paste forever when the browser prompt is left open', async () => {
    vi.useFakeTimers();
    const local = new FakeLocal();
    local.access = 'prompt';
    local.readText = vi.fn(() => new Promise<string>(() => {})); // never answered
    mount(local);
    await flush();
    let done = false;
    act(() => { void sync.beforePaste().then(() => { done = true; }); });
    await act(async () => { vi.advanceTimersByTime(450); });
    await flush();
    expect(done).toBe(true);
  });

  it('asks for access only when the user requests it, then syncs', async () => {
    const local = new FakeLocal();
    local.access = 'prompt';
    local.text = 'mine';
    mount(local);
    await flush();
    local.access = 'granted';
    await act(async () => { await sync.requestAccess(); });
    expect(sync.access).toBe('granted');
    expect(sentTexts).toEqual(['mine']);
  });

  it('keeps refused host text pending and writes it on the next gesture', async () => {
    const local = new FakeLocal();
    local.text = 'old local';
    mount(local);
    await flush();
    local.failWrites = true;
    for (const m of encodeText(1, 'from host')) act(() => sync.receive(m));
    await flush();
    expect(sync.pendingWrite).toBe(true);

    // The stale local text is not pushed over what the user copied on the host.
    await act(async () => { await sync.syncLocal(); });
    await act(async () => { await sync.syncLocal(); });
    expect(sentTexts).toEqual(['old local']);

    local.failWrites = false;
    act(() => sync.flushPending());
    await flush();
    expect(sync.pendingWrite).toBe(false);
    expect(local.text).toBe('from host');
  });

  it('copies the last host text on request', async () => {
    const local = new FakeLocal();
    local.failWrites = true;
    mount(local);
    for (const m of encodeText(1, 'host text')) act(() => sync.receive(m));
    await flush();
    local.failWrites = false;
    let ok = false;
    await act(async () => { ok = await sync.copyRemote(); });
    expect(ok).toBe(true);
    expect(local.text).toBe('host text');
    expect(sync.pendingWrite).toBe(false);
  });

  it('reports an oversized host clipboard', async () => {
    mount(new FakeLocal());
    act(() => sync.receive(encodeTooLarge(3_000_000)));
    await flush();
    expect(sync.notice).toEqual({ kind: 'remote_too_large', size: 3_000_000 });
  });

  it('refuses to send an oversized local text and tells the host', async () => {
    const local = new FakeLocal();
    local.access = 'unsupported';
    mount(local);
    await flush();
    let r = '';
    act(() => { r = sync.sendText('x'.repeat(1024 * 1024 + 1)); });
    expect(r).toBe('too_large');
    expect(sync.notice?.kind).toBe('local_too_large');
    expect(sentTexts).toEqual([]);
    expect(sentRaw).toEqual([encodeTooLarge(1024 * 1024 + 1)]);
  });

  it('sends typed text explicitly, even without read access', async () => {
    const local = new FakeLocal();
    local.access = 'unsupported';
    mount(local);
    await flush();
    act(() => { sync.sendText('typed in the panel'); });
    expect(sentTexts).toEqual(['typed in the panel']);
  });

  it('does nothing at all when the host did not allow clipboard sync', async () => {
    const local = new FakeLocal();
    local.text = 'secret';
    mount(local, false, 1000);
    await flush();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    for (const m of encodeText(1, 'from host')) act(() => sync.receive(m));
    await flush();
    expect(local.reads).toBe(0);
    expect(local.writes).toEqual([]);
    expect(sentRaw).toEqual([]);
    let r = '';
    act(() => { r = sync.sendText('x'); });
    expect(r).toBe('unavailable');
  });

  it('forgets the previous host text when sync is turned off', async () => {
    const local = new FakeLocal();
    const rerender = mount(local);
    for (const m of encodeText(1, 'host text')) act(() => sync.receive(m));
    await flush();
    expect(sync.remoteText).toBe('host text');
    rerender(false);
    await flush();
    expect(sync.remoteText).toBeNull();
  });
});
