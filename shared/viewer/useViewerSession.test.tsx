// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ANSWER_MS, OPEN_MS, useViewerSession, WAITING_AFTER_MS, type SendFn, type ViewerSession } from './useViewerSession';
import { GIVE_UP_MS, REOFFER_MS } from './reconnect';
import { LINK_GRACE_MS } from './watchLink';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeSocket {
  static CONNECTING = 0; static OPEN = 1; static CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Array<{ type: string; index?: number }> = [];
  onopen?: () => void; onclose?: () => void; onerror?: () => void;
  onmessage?: (e: { data: string }) => void;
  constructor() { FakeSocket.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
}
class FakeChannel extends EventTarget {
  readyState = 'connecting'; send = vi.fn();
  onmessage?: (e: { data: string }) => void;
}
class FakePc extends EventTarget {
  static all: FakePc[] = [];
  connectionState = 'new'; iceConnectionState = 'new'; closed = false;
  localDescription: { sdp: string } | null = null;
  ontrack?: (e: unknown) => void;
  constructor() { super(); FakePc.all.push(this); }
  channels: Record<string, FakeChannel> = {};
  createDataChannel(label: string) { return (this.channels[label] = new FakeChannel()); }
  addTransceiver() {}
  async createOffer() { if (this.closed) throw new Error('closed'); return { type: 'offer', sdp: 'v=0' }; }
  async setLocalDescription(d: { sdp: string }) { this.localDescription = d; }
  async setRemoteDescription() {}
  async addIceCandidate() {}
  close() { this.closed = true; }
  go(state: string) { this.connectionState = state; this.dispatchEvent(new Event('connectionstatechange')); }
}

let root: Root;
let s: ViewerSession;
let ask: (send: SendFn) => void | Promise<void>;
let iceServers: () => Promise<RTCIceServer[]>;
let canAsk = true;
const onJoined = vi.fn();
const onFailed = vi.fn();
const onLosing = vi.fn();
function Probe() {
  s = useViewerSession({ url: 'ws://x', iceServers: () => iceServers(), ask: send => ask(send), canAsk: () => canAsk, onJoined, onFailed, onLosing });
  return null;
}

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const socket = () => FakeSocket.all.at(-1)!;
const pc = () => FakePc.all.at(-1)!;
const openSocket = () => act(async () => { const ws = socket(); ws.readyState = 1; ws.onopen?.(); });
const dropSocket = () => act(async () => { const ws = socket(); ws.readyState = 3; ws.onclose?.(); });
const say = (msg: object) => act(async () => { socket().onmessage?.({ data: JSON.stringify(msg) }); await vi.advanceTimersByTimeAsync(0); });
const go = (state: string) => act(async () => { pc().go(state); await vi.advanceTimersByTimeAsync(0); });
const joins = () => FakeSocket.all.flatMap(w => w.sent).filter(m => m.type === 'join').length;

async function askToJoin() { act(() => s.connect()); await tick(); await openSocket(); }
async function connected() { await askToJoin(); await say({ type: 'joined' }); await go('connected'); }
async function loseLink() { await go('disconnected'); await tick(LINK_GRACE_MS); }

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = []; FakePc.all = [];
  onJoined.mockReset(); onFailed.mockReset(); onLosing.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  ask = send => send({ type: 'join', peer_id: '1', password: 'p' });
  iceServers = async () => [];
  canAsk = true;
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('RTCPeerConnection', FakePc);
  root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('connecting', () => {
  it('goes from asking to connected, and says when someone has to accept', async () => {
    await askToJoin();
    expect(s.phase).toBe('asking');
    expect(s.waiting).toBe(false);
    await tick(WAITING_AFTER_MS);
    expect(s.waiting).toBe(true);
    await say({ type: 'joined' });
    expect(s.phase).toBe('opening');
    expect(s.waiting).toBe(false);
    expect(onJoined).toHaveBeenCalledTimes(1);
    expect(socket().sent.map(m => m.type)).toEqual(['join', 'offer']);
    await go('connected');
    expect(s.phase).toBe('connected');
  });

  it('a link that never came up is an error, not a lost connection', async () => {
    await askToJoin();
    await say({ type: 'joined' });
    await go('failed');
    expect(s.phase).toBe('failed');
    expect(s.failure?.key).toBe('viewer:errors.remoteUnreachable');
  });

  it('does not wait forever for the link, for an answer, or for the server', async () => {
    await askToJoin();
    await say({ type: 'joined' });
    await tick(OPEN_MS);
    expect(s.failure?.key).toBe('viewer:errors.remoteUnreachable');
    await askToJoin();
    await tick(ANSWER_MS);
    expect(s.failure?.kind).toBe('notAnswering');
    act(() => s.connect());
    await tick(ANSWER_MS);
    expect(s.failure?.key).toBe('viewer:errors.signalingUnreachable');
  });

  it('reports a refusal once and does not join', async () => {
    await askToJoin();
    await say({ type: 'denied', reason: 'Host denied the connection' });
    expect(s.phase).toBe('failed');
    expect(onFailed.mock.calls.map(c => c[0].kind)).toEqual(['declined']);
    expect(onJoined).not.toHaveBeenCalled();
    await tick(GIVE_UP_MS);
    expect(joins()).toBe(1);
  });

  it('sends nothing after a cancel, even when the request was still being prepared', async () => {
    let ready!: () => void;
    ask = async (send) => { await new Promise<void>(r => { ready = r; }); send({ type: 'join', peer_id: '1', password: 'p' }); };
    act(() => s.connect());
    await tick();
    act(() => s.stop());
    await act(async () => { ready(); });
    await tick();
    expect(FakeSocket.all).toHaveLength(0);
    expect(s.phase).toBe('idle');
  });

  it('makes no connection after a cancel while the relay list was on its way', async () => {
    let ready!: (v: RTCIceServer[]) => void;
    iceServers = () => new Promise(r => { ready = r; });
    await askToJoin();
    await say({ type: 'joined' });
    act(() => s.stop());
    await act(async () => { ready([]); });
    await tick(OPEN_MS);
    expect(FakePc.all).toHaveLength(0);
    expect(s.phase).toBe('idle');
  });
});

describe('a connection that is lost', () => {
  it('tells before the picture goes, and only when there was one', async () => {
    await connected();
    let closed: boolean | null = null;
    onLosing.mockImplementation(() => { closed = pc().closed; });
    await say({ type: 'session_taken_over', by_name: 'Ana' });
    expect(closed).toBe(false);
    expect(s.phase).toBe('taken');
    await connected();
    await loseLink();
    expect(onLosing).toHaveBeenCalledTimes(2);
    await say({ type: 'session_taken_over' });
    expect(onLosing).toHaveBeenCalledTimes(2);
  });

  const direct = (msg: object) => act(async () => {
    pc().channels.control.onmessage?.({ data: JSON.stringify(msg) });
    await vi.advanceTimersByTimeAsync(0);
  });
  const CAPS = { type: 'capabilities', file_transfer: true, terminal: false, input: true };

  it('does not come back by itself after someone there ended it', async () => {
    await connected();
    await direct({ type: 'session_ended' });
    expect(s.phase).toBe('ended');
    expect(onLosing).toHaveBeenCalledTimes(1);
    const asked = joins();
    await tick(GIVE_UP_MS);
    expect(s.phase).toBe('ended');
    expect(joins()).toBe(asked);
  });

  it('knows when it ended because nothing was done in it', async () => {
    await connected();
    await direct({ type: 'session_ended', idle: true });
    expect(s.phase).toBe('ended');
    expect(s.idledOut).toBe(true);
    // The same news through the server, from a host that repeats it.
    await say({ type: 'session_ended' });
    expect(s.idledOut).toBe(true);
  });

  it('hears the end through the server too, and while it was coming back', async () => {
    await connected();
    await loseLink();
    await say({ type: 'session_ended' });
    expect(s.phase).toBe('ended');
  });

  it('an end from before does not stop a new request', async () => {
    await askToJoin();
    await say({ type: 'session_ended' });
    expect(s.phase).toBe('asking');
  });

  it('learns that control was taken back with the server gone', async () => {
    await connected();
    await say(CAPS);
    await dropSocket();
    await direct({ ...CAPS, input: false });
    expect(s.capabilities?.input).toBe(false);
    await direct(CAPS);
    expect(s.capabilities?.input).toBe(true);
  });

  it('takes nothing else from the direct link', async () => {
    await connected();
    await direct({ type: 'session_taken_over' });
    await act(async () => { pc().channels.control.onmessage?.({ data: 'not json' }); });
    expect(s.phase).toBe('connected');
  });

  it('a host that let this session in by itself is not asking anyone now', async () => {
    await connected();
    await dropSocket();
    await loseLink();
    await tick();
    await openSocket();
    await tick(WAITING_AFTER_MS);
    expect(s.phase).toBe('lost');
    expect(s.waiting).toBe(false);
  });

  it('a host that is away is not someone deciding', async () => {
    await askToJoin();
    await tick(WAITING_AFTER_MS);
    await say({ type: 'joined' });
    await go('connected');
    await dropSocket();
    await loseLink();
    const refuse = async () => { await openSocket(); await say({ type: 'error', code: 'agent_not_found' }); };
    // Each time it waits longer, in the end longer than it takes to suspect
    // that someone there is deciding.
    for (const wait of [0, 1_000, 2_000, 4_000]) { await tick(wait); await refuse(); }
    const asked = joins();
    expect(asked).toBe(5);
    await tick(WAITING_AFTER_MS);
    expect(joins(), 'still the same wait').toBe(asked);
    expect(s.phase).toBe('lost');
    expect(s.waiting).toBe(false);
  });

  it('comes back with a new offer, without asking the host again', async () => {
    await connected();
    await loseLink();
    expect(s.phase).toBe('lost');
    expect(socket().sent.filter(m => m.type === 'offer')).toHaveLength(2);
    expect(joins()).toBe(1);
    await go('connected');
    expect(s.phase).toBe('connected');
    expect(onJoined).toHaveBeenCalledTimes(1);
  });

  it('asks again from the beginning when that does not help, and only once while someone decides', async () => {
    await askToJoin();
    await tick(WAITING_AFTER_MS);
    await say({ type: 'joined' });
    await go('connected');
    await loseLink();
    await tick(REOFFER_MS + 10);
    expect(joins()).toBe(1);
    await openSocket();
    expect(joins()).toBe(2);
    expect(FakePc.all.every(p => p.closed), 'the dead link must not come up behind the request').toBe(true);
    await tick(50_000);
    expect(joins()).toBe(2);
    expect(s.waiting).toBe(true);
    await say({ type: 'joined' });
    await go('connected');
    expect(s.phase).toBe('connected');
  });

  it('goes on while the picture flows, whatever happens to the link to the server', async () => {
    await connected();
    await say({ type: 'agent_disconnected' });
    expect(s.phase).toBe('connected');
    await dropSocket();
    await tick(ANSWER_MS);
    expect(s.phase).toBe('connected');
    act(() => s.switchDisplay(1));
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('asks from the beginning when the host had dropped off the server', async () => {
    await connected();
    await say({ type: 'agent_disconnected' });
    await loseLink();
    await tick();
    await openSocket();
    expect(joins()).toBe(2);
  });

  it('stops trying when the answer cannot change by itself', async () => {
    await connected();
    await dropSocket();
    await loseLink();
    await tick();
    await openSocket();
    await say({ type: 'error', code: 'unauthorized' });
    expect(s.phase).toBe('failed');
    expect(s.failure?.kind).toBe('wrongPassword');
    await tick(GIVE_UP_MS);
    expect(joins()).toBe(2);
  });

  it('tries again when signed in but the access check could not be fetched, as while the server restarts', async () => {
    // Signed in, but the ticket did not come: the server was restarting.
    ask = send => send({ type: 'join', peer_id: '1', password: 'p', token: 'jwt' });
    await connected();
    await dropSocket();
    await loseLink();
    await tick();
    await openSocket();
    await say({ type: 'error', code: 'ticket_required' });
    expect(s.phase).toBe('lost');
    // The next turn brings the ticket, and the session back.
    ask = send => send({ type: 'join', peer_id: '1', password: 'p', token: 'jwt', ticket: 't' });
    await tick(1_000);
    await openSocket();
    expect(joins()).toBe(3);
  });

  it('a refusal for having no access is final for someone who is not signed in, and when asking anew', async () => {
    await connected();
    await dropSocket();
    await loseLink();
    await tick();
    await openSocket();
    await say({ type: 'error', code: 'ticket_required' });
    expect(s.phase).toBe('failed');
    expect(s.failure?.kind).toBe('noAccess');
    ask = send => send({ type: 'join', peer_id: '1', password: 'p', token: 'jwt' });
    await askToJoin();
    await say({ type: 'error', code: 'ticket_required' });
    expect(s.phase).toBe('failed');
  });

  it('gives up, stays on the lost screen, and starts over when asked', async () => {
    await connected();
    await dropSocket();
    await loseLink();
    for (let i = 0; i < 30 && !s.gaveUp; i++) { await tick(15_001); if (socket().readyState === 0) await dropSocket(); }
    expect(s.gaveUp).toBe(true);
    expect(s.phase).toBe('lost');
    const before = FakeSocket.all.length;
    act(() => s.retry());
    await tick();
    expect(FakeSocket.all.length).toBe(before + 1);
    expect(s.gaveUp).toBe(false);
  });
});

describe('coming back by itself', () => {
  const resumes = () => FakeSocket.all.flatMap(w => w.sent)
    .filter(m => m.type === 'join').map(m => (m as { resume?: string }).resume);

  it('says which session it continues, so it takes the host from nobody; a person asking does not', async () => {
    await askToJoin();
    await say({ type: 'joined', viewer_id: 'v1' });
    await go('connected');
    await dropSocket();
    await loseLink();
    await tick(); await openSocket();
    expect(resumes()).toEqual([undefined, 'v1']);
    await say({ type: 'session_taken_over', by_name: 'Bob' });
    expect(s.phase).toBe('taken');
    expect(s.takenBy).toBe('Bob');
    await askToJoin();
    expect(resumes()).toEqual([undefined, 'v1', undefined]);
  });

  it('goes back to the start when there is nothing left to ask with', async () => {
    await connected();
    await dropSocket();
    canAsk = false;
    await loseLink();
    await tick();
    expect(s.phase).toBe('idle');
    expect(joins()).toBe(1);
  });

  it('is over once it gave up: a late answer changes nothing', async () => {
    await connected();
    await dropSocket();
    await loseLink();
    await tick(GIVE_UP_MS * 2);
    expect(s.gaveUp).toBe(true);
    expect(socket().readyState).toBe(3);
    const links = FakePc.all.length;
    await say({ type: 'joined' });
    expect(FakePc.all.length).toBe(links);
    expect(s.gaveUp).toBe(true);
  });

  it('tells when a change of screen would not reach the host', async () => {
    await connected();
    expect(s.serverLink).toBe(true);
    await say({ type: 'agent_disconnected' });
    expect(s.phase).toBe('connected');
    expect(s.serverLink).toBe(false);
  });
});

describe('taken over', () => {
  it('ends for good and names who did it', async () => {
    await connected();
    await say({ type: 'session_taken_over', by_name: 'Ana' });
    expect(s.phase).toBe('taken');
    expect(s.takenBy).toBe('Ana');
    expect(pc().closed).toBe(true);
    await tick(GIVE_UP_MS);
    expect(joins()).toBe(1);
  });
});

describe('screens', () => {
  const two = [{ index: 0, width: 1, height: 1, is_primary: false }, { index: 1, width: 1, height: 1, is_primary: true }];
  const asked = () => FakeSocket.all.flatMap(w => w.sent).filter(m => m.type === 'switch_display').map(m => m.index);

  it('starts on the main one, asks once, and comes back to the one that was showing', async () => {
    await connected();
    await say({ type: 'display_list', displays: two });
    await say({ type: 'display_list', displays: two });
    expect(s.display).toBe(1);
    expect(asked()).toEqual([1]);
    act(() => s.switchDisplay(0));
    await dropSocket();
    await loseLink();
    await tick();
    await openSocket();
    await say({ type: 'joined' });
    await say({ type: 'display_list', displays: two });
    expect(s.display).toBe(0);
    expect(asked()).toEqual([1, 0, 0]);
  });
});
