// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi, onTestFinished } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { NotifyProvider } from '@pd/ui';
import '../i18n';
import { ViewerTab } from './ViewerTab';
import { DEFAULT_PREFS, type SessionPrefs } from '../sessions/prefs';
import { PRESETS } from '@pd/viewer';
import type { Session } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

// The agent-driven clipboard callback is given to usePeerLink. Capturing it here lets the test fire
// "remote clipboard changed" events directly, without simulating a real
// RTCDataChannel or RTCPeerConnection (unavailable in happy-dom anyway).
// A hoisted ref-object is required because vi.mock factories are hoisted
// above ordinary `let`/`const` declarations.
const capturedOnClipboard = vi.hoisted(() => ({ current: undefined as ((raw: unknown) => void) | undefined }));
const sendClipboard = vi.hoisted(() => ({ current: [] as string[] }));
// Reaching the session needs the direct connection to come up and a
// `capabilities` message from signaling, so both ends are captured here too.
const fakeStream = vi.hoisted(() => ({ current: null as MediaStream | null }));
const fakeAudioStream = vi.hoisted(() => ({ current: null as MediaStream | null }));
const sendInput = vi.hoisted(() => ({ current: vi.fn() }));
const capturedOnSignal = vi.hoisted(() => ({ current: undefined as ((m: unknown) => void) | undefined }));

const relays = vi.hoisted(() => ({ current: (async () => []) as () => Promise<unknown> }));
const linkEvent = vi.hoisted(() => ({ current: (() => {}) as (e: 'up' | 'lost') => void }));
vi.mock('../../../shared/viewer/usePeerLink', () => ({
  usePeerLink: (o: { onLink: (e: 'up' | 'lost') => void; iceServers: () => Promise<unknown>; onClipboard?: (raw: unknown) => void }) => {
    relays.current = o.iceServers;
    capturedOnClipboard.current = o.onClipboard;
    linkEvent.current = o.onLink;
    return {
      startOffer: async () => {},
      stream: fakeStream.current,
      audioStream: fakeAudioStream.current,
      cursor: null,
      handleAnswer: vi.fn(),
      handleIceCandidate: vi.fn(),
      sendInput: sendInput.current,
      sendClipboard: (msgs: string[]) => { sendClipboard.current.push(...msgs); return true; },
      setQuality,
      setOwnPointer,
      getPc: () => null,
      close: vi.fn(),
      disconnect: vi.fn(),
      getFtChannel: () => null,
      getTerminalChannel: () => null,
    };
  },
}));

// The system clipboard, as the desktop backend would serve it.
const fakeLocal = vi.hoisted(() => ({
  text: '',
  failWrites: false,
  writes: [] as string[],
}));
vi.mock('../lib/desktopClipboard', () => ({
  desktopClipboard: {
    readText: async () => fakeLocal.text,
    writeText: async (t: string) => {
      if (fakeLocal.failWrites) throw new Error('refused');
      fakeLocal.text = t;
      fakeLocal.writes.push(t);
    },
    readAccess: async () => 'granted',
  },
}));

// Avoid opening a real WebSocket to a fake signaling URL; these tests care
// about the clipboard-write guard and the capability gate, not negotiation.
const sentSignals = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock('../../../shared/viewer/useSignaling', () => ({
  useSignaling: (_url: string, onMessage: (m: unknown) => void) => {
    capturedOnSignal.current = onMessage;
    return { send: (m: unknown) => { sentSignals.current.push(m); }, close: () => {}, isOpen: () => true };
  },
}));

// The account's machines; empty unless a test fills it.
const machines = vi.hoisted(() => ({
  list: [] as unknown[],
  savedPassword: vi.fn(), savePassword: vi.fn(), forgetPassword: vi.fn(), iceServers: vi.fn(),
}));
vi.mock('../machines/MachinesContext', () => ({
  useMachineList: () => ({ ...machines, machines: machines.list }),
}));

// Controllable auth state; the real AuthProvider is covered by its own tests.
type FakeAuth = {
  user: unknown;
  accessToken: string | null;
  ensureFreshToken?: () => Promise<string | null>;
  connectTicket?: (accessToken: string | null, peerId: string) => Promise<string | undefined>;
};
const authState = vi.hoisted(() => ({
  current: { user: null, accessToken: null } as FakeAuth,
}));
vi.mock('../auth/AuthContext', () => ({
  // By default the "fresh" token is just the current one and no ticket can be
  // had; tests that care about either path supply their own.
  useAuth: () => ({
    ensureFreshToken: async () => authState.current.accessToken,
    connectTicket: async () => undefined,
    ...authState.current,
  }),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const session: Session = { id: '123456789', state: 'connecting' };

/** Flush both the pending microtask queue (so writeText's .then/.catch
 *  settle) and, when given a positive duration, real wall-clock time so
 *  ToastHost's dedup window (3s, see shared/ui/toastStore.ts) can be
 *  crossed for real. Wrapped in an async act() so NotifyProvider's
 *  interval-driven setState calls firing during the wait are not reported
 *  as updates outside of act(). */
function flush(ms = 0) {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
}

/** The auth_response that went out. Its HMAC is computed off the main thread, so
 *  how long it takes depends on how busy the machine is: wait for the message,
 *  not for a fixed time, or it lands in the next test. */
async function sentAuthResponse(): Promise<Record<string, unknown>> {
  const find = () => sentSignals.current.find(x => (x as { type?: string }).type === 'auth_response');
  for (let i = 0; i < 200 && !find(); i++) await flush(10);
  expect(find(), 'an auth_response must be sent').toBeDefined();
  return find() as Record<string, unknown>;
}

const onStateChange = vi.fn();
const onClose = vi.fn();
const signal = (m: object) => act(async () => { await capturedOnSignal.current!(m); });
const button = (name: string) => [...document.querySelectorAll('button')]
  .find(b => (b.getAttribute('aria-label') ?? b.textContent) === name);
const requests = () => sentSignals.current.filter(m => (m as { type: string }).type === 'request_challenge').length;

/** Types the password and asks to connect. */
async function askToConnect(password = 'pw', remember = false) {
  const input = container!.querySelector<HTMLInputElement>('input[type="password"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, password);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  if (remember) act(() => { container!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
  await act(async () => { container!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
}

/** From the password to the remote screen. */
async function reachSession(caps: Record<string, boolean> | null = { input: true, file_transfer: true, terminal: true }, toolbarPosition?: string) {
  mount(toolbarPosition);
  await askToConnect();
  await signal({ type: 'joined' });
  fakeStream.current = new MediaStream();
  if (caps) await signal({ type: 'capabilities', ...caps });
  await act(async () => { linkEvent.current('up'); });
  return container!.querySelector('video')!;
}

const stageOf = (video: Element) => video.closest<HTMLElement>('[data-testid="viewer-stage"]')!;
let prefs: Partial<SessionPrefs> = {};
const coverScreen = vi.fn(async () => {});
const setQuality = vi.hoisted(() => vi.fn());
const setOwnPointer = vi.hoisted(() => vi.fn());

function tab(toolbarPosition?: string) {
  return (
    <NotifyProvider>
      <ViewerTab session={session} signalingUrl="ws://example.invalid" onStateChange={onStateChange} onClose={onClose} onOtherAccount={() => {}} toolbarPosition={toolbarPosition} prefs={{ ...DEFAULT_PREFS, ...prefs }} coverScreen={coverScreen} />
    </NotifyProvider>
  );
}

function mount(toolbarPosition?: string) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(tab(toolbarPosition)); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  capturedOnClipboard.current = undefined;
  capturedOnSignal.current = undefined;
  fakeStream.current = null;
  fakeAudioStream.current = null;
  sendInput.current = vi.fn();
  sentSignals.current = [];
  sendClipboard.current = [];
  fakeLocal.text = '';
  fakeLocal.failWrites = false;
  fakeLocal.writes = [];
  authState.current = { user: null, accessToken: null };
  machines.list = [];
  prefs = {};
  coverScreen.mockClear();
  setQuality.mockClear();
  [machines.savedPassword, machines.savePassword, machines.forgetPassword, machines.iceServers, onStateChange, onClose].forEach(f => f.mockReset());
  vi.restoreAllMocks();
});

describe('ViewerTab connecting', () => {
  const MACHINE = { id: 'm1', peer_id: '123456789', name: 'Reception PC', is_online: true, last_seen_at: null, has_saved_password: true };
  const signedIn = (over: object = {}) => {
    authState.current = { user: { id: '1' }, accessToken: 'tok' };
    machines.list = [{ ...MACHINE, ...over }];
  };

  it('takes the relay servers from the account, else from this machine\'s own setup', async () => {
    const invoked = vi.mocked(invoke);
    invoked.mockImplementation(async cmd => (cmd === 'get_turn_credentials' ? [{ urls: 'turn:own' }] : []));
    onTestFinished(() => { invoked.mockImplementation(async () => []); });
    machines.iceServers.mockResolvedValue([{ urls: 'turn:account' }]);
    mount();
    expect(await relays.current(), 'signed out').toEqual([{ urls: 'turn:own' }]);
    signedIn();
    act(() => { root!.render(tab()); });
    expect(await relays.current()).toEqual([{ urls: 'turn:account' }]);
    machines.iceServers.mockRejectedValue(new Error('down'));
    expect(await relays.current(), 'the server did not answer').toEqual([{ urls: 'turn:own' }]);
  });

  it('shows the remote screen once the connection is up, not before', async () => {
    mount();
    expect(sentSignals.current).toEqual([]);
    await askToConnect();
    await signal({ type: 'joined' });
    expect(container!.querySelector('video'), 'still connecting').toBeNull();
    await act(async () => { linkEvent.current('up'); });
    expect(container!.querySelector('video')).not.toBeNull();
    expect(onStateChange).toHaveBeenLastCalledWith(session.id, 'connected');
  });

  it('connects at once with the saved password', async () => {
    signedIn();
    machines.savedPassword.mockResolvedValue('from-account');
    mount();
    expect(container!.textContent).toContain('Using the saved password.');
    await flush();
    expect(machines.savedPassword).toHaveBeenCalledWith('m1');
    expect(requests()).toBe(1);
  });

  it('connects nothing when it was cancelled, or signed out, while the password was on its way', async () => {
    for (const leave of [
      () => button('Cancel')!.click(),
      () => { authState.current = { user: null, accessToken: null }; root!.render(tab()); },
    ]) {
      signedIn();
      let answer!: (p: string) => void;
      machines.savedPassword.mockReturnValue(new Promise<string>((r) => { answer = r; }));
      mount();
      act(leave);
      await act(async () => { answer('from-account'); });
      await flush();
      expect(requests()).toBe(0);
      act(() => { root!.unmount(); });
      root = null;
      container!.remove();
    }
  });

  it('asks for the password when the saved one cannot be had', async () => {
    signedIn();
    machines.savedPassword.mockRejectedValue(new Error('offline'));
    mount();
    await flush();
    expect(container!.querySelector('input[type="password"]')).not.toBeNull();
    expect(requests()).toBe(0);
  });

  it('forgets a saved password the machine refuses, and says so', async () => {
    signedIn();
    machines.savedPassword.mockResolvedValue('old');
    machines.forgetPassword.mockResolvedValue(undefined);
    mount();
    await flush();
    await signal({ type: 'error', code: 'unauthorized' });
    expect(machines.forgetPassword).toHaveBeenCalledWith('m1');
    expect(container!.textContent).toContain('The saved password no longer works');
  });

  it('never forgets the saved one because a typed one was wrong', async () => {
    signedIn({ has_saved_password: false });
    mount();
    await askToConnect('typo');
    await signal({ type: 'error', code: 'unauthorized' });
    expect(machines.forgetPassword).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('That password is not right');
  });

  it('saves a password only once the machine accepted it', async () => {
    signedIn({ has_saved_password: false });
    machines.savePassword.mockResolvedValue(undefined);
    mount();
    await askToConnect('right', true);
    await signal({ type: 'denied' });
    expect(container!.textContent).toContain('The connection was not accepted');
    expect(machines.savePassword).not.toHaveBeenCalled();
    await act(async () => { button('Ask again')!.click(); });
    await signal({ type: 'joined' });
    expect(machines.savePassword).toHaveBeenCalledWith('m1', 'right');
  });

  it('says so when the password could not be saved, and goes on', async () => {
    signedIn({ has_saved_password: false });
    machines.savePassword.mockRejectedValue(new Error('500'));
    mount();
    await askToConnect('right', true);
    await signal({ type: 'joined' });
    await flush();
    expect(document.body.textContent).toContain('the password could not be saved');
  });

  it('offers no remembering to someone who is not signed in', () => {
    mount();
    expect(container!.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('asks again as the account that signed in after "no access"', async () => {
    signedIn({ has_saved_password: false });
    mount();
    await askToConnect();
    await signal({ type: 'error', code: 'ticket_required' });
    expect(button('Use another account')).toBeDefined();
    const before = requests();
    authState.current = { user: { id: '2' }, accessToken: 'tok2' };
    await act(async () => { root!.render(tab()); });
    expect(requests()).toBe(before + 1);
  });
});

describe('ViewerTab when the account changes', () => {
  const become = (id: string | null) => act(async () => {
    authState.current = { user: id ? { id } : null, accessToken: id ? `tok${id}` : null };
    root!.render(tab());
  });
  const field = () => container!.querySelector('input[type="password"]');
  const start = async (has_saved_password: boolean) => {
    authState.current = { user: { id: '1' }, accessToken: 'tok1' };
    machines.list = [{ id: 'm1', peer_id: '123456789', name: 'Reception PC', is_online: true, last_seen_at: null, has_saved_password }];
    machines.savedPassword.mockResolvedValue('from-account');
    machines.savePassword.mockResolvedValue(undefined);
    mount();
    await flush();
  };

  it('asks for a password instead of trying again with the one of the account that left', async () => {
    await start(true);
    await signal({ type: 'error', code: 'agent_not_found' });
    expect(button('Try again')).toBeDefined();
    await become(null);
    expect(field()).not.toBeNull();
    expect(requests()).toBe(1);
  });

  it('ends a request that was made with it', async () => {
    await start(true);
    await become(null);
    expect(field()).not.toBeNull();
    await signal({ type: 'challenge', nonce: 'n' });
    await flush(50);
    const answers = sentSignals.current.filter(m => (m as { type: string }).type === 'auth_response');
    expect(answers).toEqual([]);
  });

  it('does not connect the next account with it, nor touch that account\'s own', async () => {
    await start(true);
    await signal({ type: 'error', code: 'ticket_required' });
    await become('2');
    expect(requests()).toBe(1);
    await askToConnect('typo');
    await signal({ type: 'error', code: 'auth_failed' });
    expect(machines.forgetPassword).not.toHaveBeenCalled();
  });

  it('saves nothing into an account that did not ask for it', async () => {
    await start(false);
    await askToConnect('right', true);
    await become('2');
    await signal({ type: 'joined' });
    expect(machines.savePassword).not.toHaveBeenCalled();
  });

  it('leaves a live session alone, and does not start it again by itself after', async () => {
    await start(true);
    await signal({ type: 'joined' });
    await act(async () => { linkEvent.current('up'); });
    await become(null);
    expect(container!.querySelector('video')).not.toBeNull();
    await signal({ type: 'agent_disconnected' });
    await act(async () => { linkEvent.current('lost'); });
    await flush();
    expect(field()).not.toBeNull();
    expect(requests()).toBe(1);
  });
});

describe('ViewerTab when the connection is lost', () => {
  it('keeps the picture, says it is trying, and sends no input', async () => {
    const video = await reachSession();
    await act(async () => { linkEvent.current('lost'); });
    expect(container!.querySelector('video')).toBe(video);
    expect(container!.textContent).toContain('Connection lost');
    act(() => { video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(sendInput.current).not.toHaveBeenCalled();
    expect(onStateChange).toHaveBeenLastCalledWith(session.id, 'connected');
    await act(async () => { linkEvent.current('up'); });
    expect(container!.textContent).not.toContain('Connection lost');
  });
});

describe('ViewerTab only watching', () => {
  it('keeps mouse and keyboard here', async () => {
    const video = await reachSession();
    act(() => { button('Keys')!.click(); });
    act(() => { button('Only watch')!.click(); });
    act(() => { video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(sendInput.current).not.toHaveBeenCalled();
    expect(container!.textContent).toContain('Only watching');
  });
});

describe('ViewerTab input capability gate', () => {
  const mountConnected = reachSession;

  it('sends no input when the host denied it', async () => {
    // The agent drops these events anyway; sending them makes the viewer look
    // interactive while nothing happens, with no message to the user.
    const video = await mountConnected({ input: false, file_transfer: true, terminal: true });
    act(() => {
      video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      video.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a', code: 'KeyA' }));
    });
    expect(sendInput.current).not.toHaveBeenCalled();
    // ...and the cursor stops promising that clicks land.
    expect(video.style.cursor).toBe('default');
  });

  it('sends input when the host permits it', async () => {
    // The other half: a gate that refused everything would pass the test above
    // while breaking every normal session.
    const video = await mountConnected({ input: true, file_transfer: true, terminal: true });
    act(() => {
      video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      video.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a', code: 'KeyA' }));
    });
    expect(sendInput.current).toHaveBeenCalled();
    expect(video.style.cursor).toBe('crosshair');
  });

  it('sends input when the host said nothing', async () => {
    // An agent older than this feature announces no capabilities at all.
    const video = await reachSession(null);
    act(() => { video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(sendInput.current).toHaveBeenCalled();
  });
});

describe('ViewerTab with a host that has no screen', () => {
  // A server or a container: the agent says so and offers a shell instead.
  async function reachShell(terminal: boolean) {
    mount();
    await askToConnect();
    await signal({ type: 'joined' });
    await signal({ type: 'session_mode', mode: 'terminal' });
    await signal({ type: 'capabilities', input: true, file_transfer: true, terminal });
    await act(async () => { linkEvent.current('up'); });
  }

  it('shows the shell where the picture would be, and nothing that belongs to a picture', async () => {
    await reachShell(true);
    const stage = container!.querySelector('[data-testid="viewer-stage"]')!;
    expect(stage.querySelector('[data-testid="terminal-view"]')).not.toBeNull();
    expect(container!.querySelector('video')).toBeNull();
    expect(button('Picture')).toBeUndefined();
    // Still connected: not a session that never started.
    expect(onStateChange).toHaveBeenLastCalledWith(session.id, 'connected');
  });

  it('says why there is nothing when the host turned the terminal off', async () => {
    await reachShell(false);
    expect(container!.querySelector('[data-testid="terminal-view"]')).toBeNull();
    expect(container!.textContent).toContain('Terminal access is turned off');
  });

  it('shows the picture as before for a host with a screen', async () => {
    const video = await reachSession();
    expect(video).not.toBeNull();
    expect(container!.querySelector('[data-testid="terminal-view"]')).toBeNull();
  });
});

describe('ViewerTab video stage', () => {
  const mountConnected = () => reachSession();

  it('fills the stage instead of sizing itself from the frame', async () => {
    // In the flex row a <video> with width:100% took its minimum height from
    // the frame's aspect ratio; a 4:3 screen came out taller than the window
    // and its bottom rows were cut off.
    const video = await mountConnected();
    expect(video.style.position).toBe('absolute');
    expect(video.style.width).toBe('100%');
    expect(video.style.height).toBe('100%');
    expect(stageOf(video).style.overflow).toBe('hidden');
  });

  it('puts the session in fullscreen, toolbar included, not the video element', async () => {
    // A fullscreen <video> gets the webview's native media controls, which
    // swallowed clicks meant for the remote machine. The toolbar goes along so
    // its controls, and the way back out, stay reachable on whichever edge it
    // is docked to.
    const video = await mountConnected();
    const targets: Element[] = [];
    // happy-dom has no Fullscreen API; supply one for this test only.
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', {
      configurable: true,
      value: function (this: HTMLElement) { targets.push(this); return Promise.resolve(); },
    });
    onTestFinished(() => { delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen; });
    const btn = container!.querySelector<HTMLButtonElement>('[data-role="fullscreen-button"]');
    expect(btn, 'fullscreen button').not.toBeNull();
    act(() => { btn!.click(); });
    const sessionEl = container!.querySelector('[data-testid="viewer-session"]');
    expect(targets).toEqual([sessionEl]);
    expect(targets[0]).not.toBe(video);
    expect(sessionEl!.contains(video)).toBe(true);
    expect(sessionEl!.querySelector('[data-testid="session-bar"]')).not.toBeNull();
  });
});

describe('ViewerTab toolbar position', () => {
  const mountConnected = (toolbarPosition?: string) => reachSession(undefined, toolbarPosition);
  const sessionEl = () => container!.querySelector<HTMLElement>('[data-testid="viewer-session"]')!;
  const toolbar = () => container!.querySelector<HTMLElement>('[data-testid="session-bar"]')!;

  it.each([
    [undefined, 'top', 'column'],
    ['top', 'top', 'column'],
    ['bottom', 'bottom', 'column-reverse'],
    ['left', 'left', 'row'],
    ['right', 'right', 'row-reverse'],
    ['sideways', 'top', 'column'],
  ] as const)('setting %s docks the toolbar %s', async (setting, position, direction) => {
    await mountConnected(setting);
    expect(sessionEl().style.flexDirection).toBe(direction);
    expect(toolbar().dataset.position).toBe(position);
  });

  it('keeps the toolbar beside the remote screen, never inside it', async () => {
    const video = await mountConnected('right');
    const stage = stageOf(video);
    expect(stage.contains(toolbar())).toBe(false);
    expect(toolbar().parentElement).toBe(sessionEl());
    // The stage gives way in both directions, so a side bar does not push it
    // wider than the window.
    expect(stage.style.minWidth).toBe('0');
    expect(stage.style.minHeight).toBe('0');
  });

  it('moves the toolbar when the setting changes during a session', async () => {
    await mountConnected('top');
    act(() => { root!.render(tab('left')); });
    expect(toolbar().dataset.position).toBe('left');
    expect(sessionEl().style.flexDirection).toBe('row');
  });

  it('still delivers mouse and keyboard to the remote with a side toolbar', async () => {
    const video = await mountConnected('left');
    act(() => {
      video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      video.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a', code: 'KeyA' }));
    });
    expect(sendInput.current).toHaveBeenCalledWith({ type: 'mouse_down', button: 0 });
    expect(sendInput.current).toHaveBeenCalledWith({ type: 'key_down', key: 'a', code: 'KeyA' });
  });

  it('draws the stats overlay inside the stage, clear of the toolbar', async () => {
    const video = await mountConnected('top');
    act(() => { button('Picture')!.click(); });
    act(() => { button('Keep the numbers on screen')!.click(); });
    const stats = container!.querySelector('[data-testid="stats-overlay"]');
    expect(stats).not.toBeNull();
    expect(stageOf(video).contains(stats)).toBe(true);
  });
});

describe('ViewerTab clipboard sync', () => {
  async function mountConnected(caps: Record<string, boolean>) {
    const video = await reachSession({ input: true, file_transfer: true, terminal: true, ...caps });
    await flush();
    return video;
  }
  const clipboardButton = () => container!.querySelector<HTMLButtonElement>('[data-role="clipboard-button"]');
  const sentTexts = () => sendClipboard.current
    .map(m => JSON.parse(m))
    .filter(m => m.type === 'text')
    .map(m => m.data);
  const remote = (text: string) => JSON.stringify({ type: 'text', id: 1, seq: 0, total: 1, data: text });

  it('offers no clipboard when the host denied it, or said nothing (an older agent)', async () => {
    await mountConnected({ clipboard: false });
    expect(clipboardButton()).toBeNull();
    act(() => { root?.unmount(); });
    root = null;
    await mountConnected({});
    expect(clipboardButton()).toBeNull();
    // ...and nothing crosses: the local clipboard is never read or sent.
    fakeLocal.text = 'local secret';
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(sendClipboard.current).toEqual([]);
  });

  it('syncs both ways when the host allows it', async () => {
    fakeLocal.text = 'copied here before connecting';
    await mountConnected({ clipboard: true });
    expect(clipboardButton()).not.toBeNull();
    // Local -> host, on connect.
    expect(sentTexts()).toEqual(['copied here before connecting']);

    // Host -> local, written straight to the system clipboard...
    act(() => { capturedOnClipboard.current!(remote('copied on the host')); });
    await flush();
    expect(fakeLocal.writes).toEqual(['copied on the host']);
    // ...and not echoed back.
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(sentTexts()).toEqual(['copied here before connecting']);
  });

  it('flags refused host text on the button instead of toasting each copy', async () => {
    await mountConnected({ clipboard: true });
    fakeLocal.failWrites = true;
    act(() => { capturedOnClipboard.current!(remote('one')); });
    act(() => { capturedOnClipboard.current!(remote('two')); });
    await flush();
    expect(document.querySelectorAll('[data-testid="toast"]')).toHaveLength(0);
    expect(clipboardButton()!.title).toBe('Text copied on the remote machine is waiting: open to copy it here');
    expect(container!.querySelector('[data-role="clipboard-pending-dot"]')).not.toBeNull();
  });

  it('opens the panel with the last host text', async () => {
    await mountConnected({ clipboard: true });
    act(() => { capturedOnClipboard.current!(remote('shown in the panel')); });
    await flush();
    act(() => { clipboardButton()!.click(); });
    expect(container!.querySelector('[data-testid="clipboard-panel"]')).not.toBeNull();
    expect(container!.querySelector('[data-role="clipboard-remote"]')!.textContent).toBe('shown in the panel');
  });

  it('holds Ctrl+V until the local clipboard has been sent', async () => {
    const video = await mountConnected({ clipboard: true });
    fakeLocal.text = 'paste me';
    act(() => {
      video.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'v', code: 'KeyV', ctrlKey: true }));
    });
    expect(sendInput.current).not.toHaveBeenCalledWith({ type: 'key_down', key: 'v', code: 'KeyV' });
    await flush(100);
    expect(sentTexts()).toContain('paste me');
    expect(sendInput.current).toHaveBeenCalledWith({ type: 'key_down', key: 'v', code: 'KeyV' });
  });
});

describe('ViewerTab identifies the viewer on the HMAC auth_response', () => {
  /** Mount, answer a challenge, and return the auth_response that went out. */
  async function answerChallenge() {
    mount();
    await askToConnect();
    await signal({ type: 'challenge', nonce: 'abcd' });
    return sentAuthResponse();
  }

  it('includes the access token when signed in', async () => {
    authState.current = { user: { id: '1' }, accessToken: 'the-access-token' };
    const m = await answerChallenge();
    expect(m.token).toBe('the-access-token');
  });

  it('omits the token key entirely when signed out', async () => {
    const m = await answerChallenge();
    expect('token' in m).toBe(false);
  });

  it('omits the token while a token exists but no user was established', async () => {
    // signIn stores the token before me() resolves; a failed me() leaves this state.
    authState.current = { user: null, accessToken: 'half-signed-in' };
    const m = await answerChallenge();
    expect('token' in m).toBe(false);
  });

  it('sends the refreshed token when the current one was about to expire', async () => {
    const ensureFreshToken = vi.fn(async () => 'the-fresh-token');
    authState.current = { user: { id: '1' }, accessToken: 'the-stale-token', ensureFreshToken };
    const m = await answerChallenge();
    expect(ensureFreshToken).toHaveBeenCalled();
    expect(m.token).toBe('the-fresh-token');
  });

  it('connects anonymously, with no token key, when the refresh fails', async () => {
    authState.current = { user: { id: '1' }, accessToken: 'the-stale-token', ensureFreshToken: async () => null };
    const m = await answerChallenge();
    expect('token' in m).toBe(false);
  });
});

describe('ViewerTab sends a connect ticket on the HMAC auth_response (team access)', () => {
  async function answerChallenge() {
    mount();
    await askToConnect();
    await signal({ type: 'challenge', nonce: 'abcd' });
    return sentAuthResponse();
  }

  it('asks for a ticket for this peer with the fresh token and sends it', async () => {
    const connectTicket = vi.fn(async () => 'v1.p.s');
    authState.current = {
      user: { id: '1' }, accessToken: 'the-stale-token',
      ensureFreshToken: async () => 'the-fresh-token', connectTicket,
    };
    const m = await answerChallenge();
    expect(connectTicket).toHaveBeenCalledWith('the-fresh-token', session.id);
    expect(m.ticket).toBe('v1.p.s');
    expect(m.token).toBe('the-fresh-token');
  });

  it('omits the ticket key entirely when none could be had', async () => {
    authState.current = { user: { id: '1' }, accessToken: 'tok', connectTicket: async () => undefined };
    const m = await answerChallenge();
    expect('ticket' in m).toBe(false);
    expect(m.token).toBe('tok');
  });

  it('still answers the challenge when signed out (a standalone host needs no ticket)', async () => {
    const connectTicket = vi.fn(async (token: string | null) => (token ? 'unexpected' : undefined));
    authState.current = { user: null, accessToken: null, connectTicket };
    const m = await answerChallenge();
    expect('ticket' in m).toBe(false);
    expect(connectTicket).toHaveBeenCalledWith(null, session.id);
  });

  it('explains a refusal on the grant rather than calling it a wrong password', async () => {
    mount();
    await askToConnect();
    await signal({ type: 'error', code: 'ticket_required' });
    expect(container!.textContent).toContain('You do not have access to this machine');
  });
});

describe('ViewerTab when another viewer takes the session over', () => {
  it('covers the frozen picture, names who took over, and can take it back', async () => {
    // The message used to fall through the handler, leaving a dead stream on
    // screen with no explanation.
    const video = await reachSession();
    await signal({ type: 'session_taken_over', by_name: 'Ana Pop' });
    expect(container!.querySelector('[data-testid="session-notice"]')!.textContent).toContain('Ana Pop took over this session');
    act(() => { video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(sendInput.current).not.toHaveBeenCalled();
    const before = requests();
    await act(async () => { button('Take it back')!.click(); });
    expect(requests()).toBe(before + 1);
  });

  it('explains it even when the other viewer is anonymous', async () => {
    await reachSession();
    await signal({ type: 'session_taken_over' });
    expect(container!.textContent).toContain('Someone else took over this session');
  });
});

describe('ViewerTab host audio', () => {
  let played: HTMLMediaElement[];
  let refuseAudible: boolean;

  beforeEach(() => {
    played = [];
    refuseAudible = false;
    // The webview's autoplay rule: audible playback may be refused until the
    // user interacts with the page; muted playback is always allowed.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      if (this.tagName === 'AUDIO' && !this.muted && refuseAudible) {
        return Promise.reject(Object.assign(new Error('no gesture'), { name: 'NotAllowedError' }));
      }
      played.push(this);
      return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });

  async function mountConnected(caps: Record<string, boolean>) {
    fakeAudioStream.current = new MediaStream();
    await reachSession({ input: true, file_transfer: true, terminal: true, ...caps });
    await flush();
  }
  const audioButton = () => container!.querySelector<HTMLButtonElement>('[data-role="audio-button"]');
  const audioEl = () => container!.querySelector<HTMLAudioElement>('audio[data-role="remote-audio"]')!;

  it('offers no sound control when the host keeps audio off, or said nothing (an older agent)', async () => {
    await mountConnected({ audio: false });
    expect(audioButton()).toBeNull();
    expect(played.filter(e => e.tagName === 'AUDIO')).toHaveLength(0);
    act(() => { root?.unmount(); });
    root = null;
    container?.remove();
    await mountConnected({});
    expect(audioButton()).toBeNull();
  });

  it('plays the host sound and lets the user mute it', async () => {
    await mountConnected({ audio: true });
    expect(audioButton()).not.toBeNull();
    expect(audioEl().srcObject).toBe(fakeAudioStream.current);
    expect(audioEl().muted).toBe(false);
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('true');
    expect(audioButton()!.title).toMatch(/^Mute the remote/);

    await act(async () => { audioButton()!.click(); });
    await flush();
    expect(audioEl().muted).toBe(true);
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('false');
    expect(audioButton()!.title).toMatch(/^Play the remote/);

    await act(async () => { audioButton()!.click(); });
    await flush();
    expect(audioEl().muted).toBe(false);
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the sound as held when the webview blocks autoplay, and starts it on the button', async () => {
    refuseAudible = true;
    await mountConnected({ audio: true });
    expect(audioEl().muted).toBe(true);
    expect(audioButton()!.title).toMatch(/^Sound is paused until you click/);
    expect(container!.querySelector('[data-role="audio-blocked-dot"]')).not.toBeNull();

    refuseAudible = false; // the click is the gesture the webview waited for
    await act(async () => { audioButton()!.click(); });
    await flush();
    expect(audioEl().muted).toBe(false);
    expect(container!.querySelector('[data-role="audio-blocked-dot"]')).toBeNull();
  });
});

describe('ViewerTab with the preferences of this device', () => {
  const BOX = { left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, x: 0, y: 0, toJSON() {} };
  const show = async (video: HTMLVideoElement, width: number, height: number) => {
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: width });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: height });
    video.getBoundingClientRect = () => BOX as DOMRect;
    await act(async () => { video.dispatchEvent(new Event('resize')); });
  };
  const point = (video: HTMLVideoElement, clientX: number, clientY: number) => {
    act(() => { video.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX, clientY })); });
    return sendInput.current.mock.calls.filter(c => c[0].type === 'mouse_move').pop()![0];
  };

  it('starts with the chosen picture', async () => {
    prefs = { quality: PRESETS.reaction };
    await reachSession();
    expect(setQuality).toHaveBeenCalledWith(PRESETS.reaction);
  });

  it('stretched, the pointer is measured against the whole box', async () => {
    const video = await reachSession();
    await show(video, 500, 500);
    expect(point(video, 250, 250)).toMatchObject({ x: 0, y: 0.5 });
    prefs = { viewMode: 'stretch' };
    act(() => { root!.render(tab()); });
    expect(video.style.objectFit).toBe('fill');
    expect(point(video, 250, 250)).toMatchObject({ x: 0.25, y: 0.5 });
  });

  it('with a pointer of its own, says when it is beside the picture', async () => {
    localStorage.setItem('pd-own-pointer', JSON.stringify([session.id]));
    onTestFinished(() => localStorage.removeItem('pd-own-pointer'));
    const video = await reachSession({ input: true, file_transfer: true, terminal: true, own_pointer: true });
    expect(setOwnPointer).toHaveBeenLastCalledWith(true);
    expect(video.style.cursor).toBe('default');
    await show(video, 500, 500);
    const at = (clientX: number, buttons = 0) => {
      act(() => { video.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX, clientY: 250, buttons })); });
      return sendInput.current.mock.lastCall![0];
    };
    expect(at(500)).toEqual({ type: 'mouse_move', x: 0.5, y: 0.5 });
    expect(at(100)).toEqual({ type: 'pointer_left' });
    expect(at(100, 1).type).toBe('mouse_move');
  });

  it('in its original size the picture scrolls, and typing does not move it', async () => {
    prefs = { viewMode: 'original' };
    const video = await reachSession();
    await show(video, 2560, 1440);
    expect(video.parentElement!.style.width).toBe('2560px');
    expect(container!.querySelector<HTMLElement>('[data-testid="viewer-scroll"]')!.style.overflow).toBe('auto');
    const focus = vi.spyOn(video, 'focus');
    act(() => { video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('is as large as the other screen, not as the picture that was sent of it', async () => {
    prefs = { viewMode: 'original' };
    const video = await reachSession();
    const screen = { width: 2560, height: 1440, is_primary: true };
    await signal({ type: 'display_list', displays: [{ index: 0, ...screen }] });
    await show(video, 1280, 720);
    expect(video.parentElement!.style.width).toBe('2560px');
    // Another screen's picture, until the one that was asked for comes.
    await show(video, 1024, 1280);
    expect(video.parentElement!.style.width).toBe('1024px');
  });

  it('opens in full screen through the window when the page may not, and leaves the same way', async () => {
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: () => Promise.reject(new TypeError('no click')) });
    onTestFinished(() => { delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen; });
    prefs = { fullScreen: true };
    await reachSession();
    expect(coverScreen).toHaveBeenLastCalledWith(true);
    expect(container!.querySelector('[data-testid="fullscreen-pill"]')).not.toBeNull();
    await act(async () => { button('Leave full screen')!.click(); });
    expect(coverScreen).toHaveBeenLastCalledWith(false);
    expect(container!.querySelector('[data-testid="fullscreen-pill"]')).toBeNull();
    // A link that comes back does not bring it along.
    await act(async () => { linkEvent.current('lost'); });
    await act(async () => { linkEvent.current('up'); });
    expect(coverScreen).toHaveBeenCalledTimes(2);
  });

  it('stays in its window otherwise', async () => {
    await reachSession();
    expect(coverScreen).not.toHaveBeenCalled();
  });

  it('keeps the sound off until it is asked for', async () => {
    fakeAudioStream.current = new MediaStream();
    prefs = { sound: false };
    await reachSession({ input: true, file_transfer: true, terminal: true, audio: true });
    expect(container!.querySelector('[data-role="audio-button"]')!.getAttribute('aria-pressed')).toBe('false');
  });
});
