// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useSignaling } from './useSignaling';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void; onclose?: () => void; onerror?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(s: string) { this.sent.push(s); }
  // A real socket reports its close later, after it may have been replaced.
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  drop() { this.readyState = 3; this.onerror?.(); this.onclose?.(); }
}

let root: Root;
let api: ReturnType<typeof useSignaling<{ type: string }>>;
const onMessage = vi.fn();
const onDown = vi.fn();
function Probe() { api = useSignaling<{ type: string }>('ws://x', onMessage, onDown); return null; }

beforeEach(() => {
  FakeSocket.all = [];
  onMessage.mockReset(); onDown.mockReset();
  vi.stubGlobal('WebSocket', FakeSocket);
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

describe('useSignaling', () => {
  it('opens no socket until there is something to say, then sends it in order', () => {
    expect(FakeSocket.all).toHaveLength(0);
    api.send({ type: 'a' }); api.send({ type: 'b' });
    expect(FakeSocket.all).toHaveLength(1);
    FakeSocket.all[0].open();
    expect(FakeSocket.all[0].sent).toEqual(['{"type":"a"}', '{"type":"b"}']);
    expect(api.isOpen()).toBe(true);
  });

  it('opens a new socket when the old one died while nobody was talking', () => {
    api.send({ type: 'a' });
    FakeSocket.all[0].open();
    FakeSocket.all[0].drop();
    expect(onDown).toHaveBeenCalledTimes(1);
    api.send({ type: 'b' });
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1].open();
    expect(FakeSocket.all[1].sent).toEqual(['{"type":"b"}']);
  });

  it('says nothing about a close it asked for, nor about a socket it replaced', () => {
    api.send({ type: 'a' });
    const first = FakeSocket.all[0];
    first.open();
    api.close();
    first.onclose?.();
    api.send({ type: 'b' });
    first.onmessage?.({ data: '{"type":"late"}' });
    first.onclose?.();
    expect(onDown).not.toHaveBeenCalled();
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('does not send what was queued for a socket that never opened', () => {
    api.send({ type: 'old' });
    FakeSocket.all[0].drop();
    api.send({ type: 'new' });
    FakeSocket.all[1].open();
    expect(FakeSocket.all[1].sent).toEqual(['{"type":"new"}']);
  });

  it('skips a malformed message', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    api.send({ type: 'a' });
    FakeSocket.all[0].open();
    FakeSocket.all[0].onmessage?.({ data: '{' });
    FakeSocket.all[0].onmessage?.({ data: '{"type":"ok"}' });
    expect(onMessage.mock.calls).toEqual([[{ type: 'ok' }]]);
  });
});
