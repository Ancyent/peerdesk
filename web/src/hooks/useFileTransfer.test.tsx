// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { CHUNK_SIZE, useFileTransfer } from './useFileTransfer';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Hook = ReturnType<typeof useFileTransfer>;
let root: Root | null = null;
// Filled from an effect: writing it during render is a side effect the
// React lint rules forbid.
const hook = { current: null as unknown as Hook };

function Harness({ ch }: { ch: RTCDataChannel }) {
  const h = useFileTransfer(ch);
  useEffect(() => { hook.current = h; });
  return null;
}

function fakeChannel() {
  const send = vi.fn();
  const target = new EventTarget();
  const ch = Object.assign(target, { readyState: 'open', bufferedAmount: 0, send }) as unknown as RTCDataChannel;
  const close = () => act(() => { Object.assign(ch, { readyState: 'closed' }); target.dispatchEvent(new Event('close')); });
  return { ch, send, close };
}

function mount(ch: RTCDataChannel) {
  const el = document.createElement('div');
  root = createRoot(el);
  act(() => { root!.render(<Harness ch={ch} />); });
}

/** Offer a file, accept it, and let every chunk go out. Returns the offer id. */
async function sendAccepted(send: ReturnType<typeof vi.fn>) {
  let done!: Promise<void>;
  act(() => { done = hook.current.sendFile(new File(['hello'], 'a.txt')); });
  const offer = JSON.parse(send.mock.calls[0][0] as string) as { id: string };
  await act(async () => {
    hook.current.handleMessage(JSON.stringify({ type: 'ft_accept', id: offer.id }));
    await done;
  });
  return offer.id;
}

afterEach(() => { act(() => { root?.unmount(); }); root = null; });

describe('useFileTransfer replies after the accept', () => {
  it('fails the transfer when the host rejects it after accepting', async () => {
    // The agent accepts, receives every byte, then fails to save the file and
    // says so with ft_reject. That reply used to be dropped because only a
    // pending offer listened for it, so the bar sat on "sending" forever.
    const { ch, send } = fakeChannel();
    mount(ch);
    const id = await sendAccepted(send);
    act(() => { hook.current.handleMessage(JSON.stringify({ type: 'ft_reject', id, reason: 'disk full' })); });
    expect(hook.current.transfer?.status).toBe('error');
    expect(hook.current.transfer?.reason).toBe('disk full');
  });

  it('ignores a reject meant for another transfer', async () => {
    const { ch, send } = fakeChannel();
    mount(ch);
    await sendAccepted(send);
    act(() => { hook.current.handleMessage(JSON.stringify({ type: 'ft_reject', id: 'someone-else' })); });
    expect(hook.current.transfer?.status).toBe('sending');
  });

  it('keeps the reason of a reject that refuses the offer', async () => {
    const { ch, send } = fakeChannel();
    mount(ch);
    let done!: Promise<void>;
    act(() => { done = hook.current.sendFile(new File(['x'], 'b.txt')); });
    const { id } = JSON.parse(send.mock.calls[0][0] as string) as { id: string };
    await act(async () => {
      hook.current.handleMessage(JSON.stringify({ type: 'ft_reject', id, reason: 'Remote is locked' }));
      await done;
    });
    expect(hook.current.transfer?.status).toBe('error');
    expect(hook.current.transfer?.reason).toBe('Remote is locked');
  });

  it('clears a file a moment after it arrived, but not the next one already on its way', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    const { ch, send } = fakeChannel();
    mount(ch);
    const first = await sendAccepted(send);
    act(() => { hook.current.handleMessage(JSON.stringify({ type: 'ft_done', id: first })); });
    expect(hook.current.transfer?.status).toBe('done');
    send.mockClear();
    const second = await sendAccepted(send);
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(hook.current.transfer).toMatchObject({ id: second, status: 'sending' });
    act(() => { hook.current.handleMessage(JSON.stringify({ type: 'ft_done', id: second })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(hook.current.transfer).toBeNull();
    vi.useRealTimers();
  });

  it('sends pieces the agent can read: 64 KB and over closes its channel', async () => {
    const { ch, send } = fakeChannel();
    mount(ch);
    let done!: Promise<void>;
    const size = 3 * 64 * 1024 + 5;
    act(() => { done = hook.current.sendFile(new File([new Uint8Array(size)], 'big.bin')); });
    const { id } = JSON.parse(send.mock.calls[0][0] as string) as { id: string };
    await act(async () => { hook.current.handleMessage(JSON.stringify({ type: 'ft_accept', id })); await done; });
    const pieces = send.mock.calls.slice(1).map(c => (c[0] as ArrayBuffer).byteLength);
    expect(Math.max(...pieces)).toBe(CHUNK_SIZE);
    expect(CHUNK_SIZE).toBeLessThan(65535);
    expect(pieces.reduce((a, b) => a + b, 0)).toBe(size);
    expect(hook.current.transfer?.sent).toBe(size);
  });

  it('says so when the channel closes under a file, and when there is none to send on', async () => {
    const { ch, send, close } = fakeChannel();
    mount(ch);
    await sendAccepted(send);
    close();
    expect(hook.current.transfer?.status).toBe('error');
    await act(async () => { await hook.current.sendFile(new File(['x'], 'later.txt')); });
    expect(hook.current.transfer).toMatchObject({ name: 'later.txt', status: 'error' });
  });

  it('does not offer an empty file: the agent would close the channel over it', async () => {
    const { ch, send } = fakeChannel();
    mount(ch);
    await act(async () => { await hook.current.sendFile(new File([], 'empty.txt')); });
    expect(send).not.toHaveBeenCalled();
    expect(hook.current.transfer).toMatchObject({ name: 'empty.txt', status: 'error', empty: true });
  });
});
