// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi, onTestFinished } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';
import { ViewerTab } from './ViewerTab';
import type { Session } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The agent-driven clipboard callback is the second argument useWebRTC is
// constructed with (see ViewerTab.tsx). Capturing it here lets the test fire
// "remote clipboard changed" events directly, without simulating a real
// RTCDataChannel or RTCPeerConnection (unavailable in happy-dom anyway).
// A hoisted ref-object is required because vi.mock factories are hoisted
// above ordinary `let`/`const` declarations.
const capturedOnClipboard = vi.hoisted(() => ({ current: undefined as ((raw: unknown) => void) | undefined }));
const sendClipboard = vi.hoisted(() => ({ current: [] as string[] }));
// Reaching the connected view needs a stream from useWebRTC and a
// `capabilities` message from signaling, so both ends are captured here too.
const fakeStream = vi.hoisted(() => ({ current: null as MediaStream | null }));
const fakeAudioStream = vi.hoisted(() => ({ current: null as MediaStream | null }));
const sendInput = vi.hoisted(() => ({ current: vi.fn() }));
const capturedOnSignal = vi.hoisted(() => ({ current: undefined as ((m: unknown) => void) | undefined }));

vi.mock('../hooks/useWebRTC', () => ({
  useWebRTC: (_send: unknown, onClipboardFromAgent?: (raw: unknown) => void) => {
    capturedOnClipboard.current = onClipboardFromAgent;
    return {
      startOffer: vi.fn(),
      stream: fakeStream.current,
      audioStream: fakeAudioStream.current,
      cursor: null,
      handleAnswer: vi.fn(),
      handleIceCandidate: vi.fn(),
      sendInput: sendInput.current,
      sendClipboard: (msgs: string[]) => { sendClipboard.current.push(...msgs); return true; },
      setQuality: vi.fn(),
      getPc: () => null,
      disconnect: vi.fn(),
      getFtChannel: () => null,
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
vi.mock('../hooks/useSignaling', () => ({
  useSignaling: (_url: string, onMessage: (m: unknown) => void) => {
    capturedOnSignal.current = onMessage;
    return { send: (m: unknown) => { sentSignals.current.push(m); } };
  },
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

function tab(toolbarPosition?: string) {
  return (
    <NotifyProvider>
      <ViewerTab session={session} signalingUrl="ws://example.invalid" onStateChange={() => {}} onClose={() => {}} toolbarPosition={toolbarPosition} />
    </NotifyProvider>
  );
}

function mount(toolbarPosition?: string) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(tab(toolbarPosition)); });
}

function toasts() {
  return document.querySelectorAll('[data-testid="toast"]');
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
  vi.restoreAllMocks();
});

describe('ViewerTab reaching the connected view', () => {
  it('shows the remote screen once the stream arrives', async () => {
    // The <video> only renders when viewState is 'connected', and viewState
    // only became 'connected' from an effect that required the <video> to
    // already exist. The two waited on each other, so a session that had
    // negotiated fine still died on the 15s ICE timeout.
    mount();
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    expect(container!.querySelector('video'), 'still negotiating').toBeNull();

    fakeStream.current = new MediaStream();
    // Any signaling message re-renders with the new stream, the way a real
    // ontrack-driven setState would.
    await act(async () => {
      await capturedOnSignal.current!({ type: 'capabilities', input: true, file_transfer: true, terminal: true });
    });
    expect(container!.querySelector('video'), 'the stream arriving IS the connection succeeding').not.toBeNull();
  });
});

describe('ViewerTab input capability gate', () => {
  /** Drive the component into the connected view the way signaling does. */
  async function mountConnected(capabilities: { input: boolean; file_transfer: boolean; terminal: boolean }) {
    mount();
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    fakeStream.current = new MediaStream();
    await act(async () => { await capturedOnSignal.current!({ type: 'capabilities', ...capabilities }); });
    const video = container!.querySelector('video');
    expect(video, 'the connected view must be rendered').not.toBeNull();
    return video!;
  }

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
    mount();
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    fakeStream.current = new MediaStream();
    await act(async () => { await capturedOnSignal.current!({ type: 'display_list', displays: [] }); });
    const video = container!.querySelector('video')!;
    act(() => { video.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(sendInput.current).toHaveBeenCalled();
  });
});

describe('ViewerTab video stage', () => {
  async function mountConnected() {
    mount();
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    fakeStream.current = new MediaStream();
    await act(async () => { await capturedOnSignal.current!({ type: 'capabilities', input: true, file_transfer: true, terminal: true }); });
    return container!.querySelector('video')!;
  }

  it('fills the stage instead of sizing itself from the frame', async () => {
    // In the flex row a <video> with width:100% took its minimum height from
    // the frame's aspect ratio; a 4:3 screen came out taller than the window
    // and its bottom rows were cut off.
    const video = await mountConnected();
    expect(video.style.position).toBe('absolute');
    expect(video.style.width).toBe('100%');
    expect(video.style.height).toBe('100%');
    expect(video.parentElement!.style.overflow).toBe('hidden');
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
    const btn = Array.from(container!.querySelectorAll('button')).find(b => b.textContent?.includes('Fullscreen'));
    expect(btn, 'toolbar fullscreen button').toBeDefined();
    act(() => { btn!.click(); });
    const sessionEl = container!.querySelector('[data-testid="viewer-session"]');
    expect(targets).toEqual([sessionEl]);
    expect(targets[0]).not.toBe(video);
    expect(sessionEl!.contains(video)).toBe(true);
    expect(sessionEl!.querySelector('[data-testid="viewer-toolbar"]')).not.toBeNull();
  });
});

describe('ViewerTab toolbar position', () => {
  async function mountConnected(toolbarPosition?: string) {
    mount(toolbarPosition);
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    fakeStream.current = new MediaStream();
    await act(async () => { await capturedOnSignal.current!({ type: 'capabilities', input: true, file_transfer: true, terminal: true }); });
    return container!.querySelector('video')!;
  }
  const sessionEl = () => container!.querySelector<HTMLElement>('[data-testid="viewer-session"]')!;
  const toolbar = () => container!.querySelector<HTMLElement>('[data-testid="viewer-toolbar"]')!;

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
    const stage = video.parentElement!;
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
    const statsBtn = container!.querySelector<HTMLButtonElement>('button[title="Connection stats"]')!;
    act(() => { statsBtn.click(); });
    const stats = container!.querySelector('[data-testid="stats-overlay"]');
    expect(stats).not.toBeNull();
    expect(video.parentElement!.contains(stats)).toBe(true);
  });
});

describe('ViewerTab clipboard sync', () => {
  async function mountConnected(caps: Record<string, boolean>) {
    mount();
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    fakeStream.current = new MediaStream();
    await act(async () => {
      await capturedOnSignal.current!({ type: 'capabilities', input: true, file_transfer: true, terminal: true, ...caps });
    });
    await flush();
    return container!.querySelector('video')!;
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
    await act(async () => { await capturedOnSignal.current!({ type: 'challenge', nonce: 'abcd' }); });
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
    await act(async () => { await capturedOnSignal.current!({ type: 'challenge', nonce: 'abcd' }); });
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
    await act(async () => { await capturedOnSignal.current!({ type: 'error', code: 'ticket_required' }); });
    await flush();
    expect(container!.textContent).toContain('You do not have access to this machine');
  });
});

describe('ViewerTab when another viewer takes the session over', () => {
  async function mountConnected() {
    mount();
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    fakeStream.current = new MediaStream();
    await act(async () => {
      await capturedOnSignal.current!({ type: 'capabilities', input: true, file_transfer: true, terminal: true });
    });
    expect(container!.querySelector('video')).not.toBeNull();
  }

  it('leaves the frozen video and names who took over', async () => {
    // The message used to fall through the handler, leaving a dead stream on
    // screen with no explanation.
    await mountConnected();
    await act(async () => { await capturedOnSignal.current!({ type: 'session_taken_over', by_name: 'Ana Pop' }); });
    expect(container!.querySelector('video')).toBeNull();
    expect(container!.textContent).toContain('This session was taken over by Ana Pop');
  });

  it('explains it even when the other viewer is anonymous', async () => {
    await mountConnected();
    await act(async () => { await capturedOnSignal.current!({ type: 'session_taken_over' }); });
    expect(container!.textContent).toContain('This session was taken over by another viewer');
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
    mount();
    await act(async () => { await capturedOnSignal.current!({ type: 'joined' }); });
    fakeStream.current = new MediaStream();
    fakeAudioStream.current = new MediaStream();
    await act(async () => {
      await capturedOnSignal.current!({ type: 'capabilities', input: true, file_transfer: true, terminal: true, ...caps });
    });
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
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('false');
    expect(audioButton()!.title).toMatch(/^Mute the remote/);

    await act(async () => { audioButton()!.click(); });
    await flush();
    expect(audioEl().muted).toBe(true);
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('true');
    expect(audioButton()!.title).toMatch(/^Play the remote/);

    await act(async () => { audioButton()!.click(); });
    await flush();
    expect(audioEl().muted).toBe(false);
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('false');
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
