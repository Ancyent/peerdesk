// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import i18n from '../i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Every window on one bus, as the Rust side carries their events: a listener
// that names no window hears what is sent to any of them.
const bus = vi.hoisted(() => ({ on: [] as Array<{ name: string; to?: string; cb: (e: { payload: unknown }) => void }>, log: [] as string[] }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, cb: (e: { payload: unknown }) => void, options?: { target?: string }) => {
    const entry = { name, cb, to: options?.target };
    bus.on.push(entry);
    return () => { bus.on = bus.on.filter(e => e !== entry); };
  },
  emitTo: async (to: string, name: string, payload: unknown) => {
    bus.log.push(`${to} ${name}`);
    const sent = JSON.parse(JSON.stringify(payload));
    bus.on.filter(e => e.name === name && (!e.to || e.to === to)).forEach(e => e.cb({ payload: sent }));
  },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => undefined) }));
const win = vi.hoisted(() => ({ close: vi.fn(async () => {}), closing: null as null | (() => void) }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'session-987654321', close: win.close, minimize: vi.fn(), toggleMaximize: vi.fn(),
    isMaximized: async () => false, onResized: async () => () => {},
    onCloseRequested: async (cb: () => void) => { win.closing = cb; return () => {}; },
  }),
}));

import { CALL_TIMEOUT_MS, sessionOf, useMainWindow, useServeSessions, type Services, type Shared } from './bridge';
import { DEFAULT_PREFS, sessionPrefs } from './prefs';
import { DEFAULT_SETTINGS } from '../types';
import { PRESETS } from '@pd/viewer';
import { SessionWindow } from './SessionWindow';

const SHARED: Shared = {
  user: { id: '1', email: 'ana@example.com', name: 'Ana' } as Shared['user'], accessToken: 'a',
  machines: [{ id: 'm', peer_id: '987654321', name: 'Reception PC', is_online: true, has_saved_password: true }] as unknown as Shared['machines'],
  signalingUrl: 'ws://server.example/ws', language: 'en', toolbarPosition: 'top', prefs: DEFAULT_PREFS,
};
const services = {
  ensureFreshToken: vi.fn(async () => 'fresh'), connectTicket: vi.fn(async () => 'ticket'), iceServers: vi.fn(async () => []),
  savedPassword: vi.fn(async () => null as string | null), savePassword: vi.fn(async () => {}), forgetPassword: vi.fn(async () => {}),
  signIn: vi.fn(async () => {}), report: vi.fn(async () => {}),
} satisfies Services;
const onClosed = vi.fn();

function Main({ shared = SHARED, open = ['987654321'] }) {
  useServeSessions(open, shared, services, onClosed);
  return null;
}
let viewer: ReturnType<typeof useMainWindow>;
function Viewer() { viewer = useMainWindow('session-987654321'); return null; }

let roots: Root[] = [];
const mount = async (node: React.ReactNode) => {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  roots.push(root);
  await act(async () => { root.render(node); });
  return root;
};
beforeEach(() => { bus.on = []; bus.log = []; Object.values(services).forEach(f => f.mockClear()); win.close.mockClear(); onClosed.mockClear(); });
afterEach(async () => { roots.forEach(r => act(() => r.unmount())); roots = []; document.body.innerHTML = ''; vi.useRealTimers(); vi.unstubAllGlobals(); await i18n.changeLanguage('en'); });

describe('a session window and the main one', () => {
  it('gets the account when it opens, and every change after', async () => {
    const main = await mount(<Main />);
    await mount(<Viewer />);
    expect(viewer.shared).toEqual(SHARED);
    await act(async () => { main.render(<Main shared={{ ...SHARED, user: null, accessToken: null }} />); });
    expect(viewer.shared?.user).toBeNull();
  });

  it('keeps asking until the main window is there', async () => {
    vi.useFakeTimers();
    await mount(<Viewer />);
    expect(viewer.shared).toBeNull();
    await mount(<Main open={[]} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(viewer.shared).toEqual(SHARED);
    const asked = bus.log.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(bus.log.length).toBe(asked);
  });

  it('has things done for it, failures included', async () => {
    await mount(<Main />);
    await mount(<Viewer />);
    expect(await viewer.services.ensureFreshToken()).toBe('fresh');
    expect(await viewer.services.connectTicket('fresh', '987654321')).toBe('ticket');
    expect(services.connectTicket).toHaveBeenCalledWith('fresh', '987654321');
    services.connectTicket.mockResolvedValueOnce(undefined as unknown as string);
    expect(await viewer.services.connectTicket(null, '1')).toBeUndefined();
    services.savePassword.mockRejectedValueOnce(new Error('500'));
    await expect(viewer.services.savePassword('m', 'pw')).rejects.toThrow('500');
  });

  it('hears only its own answers, with another session open', async () => {
    let other!: ReturnType<typeof useMainWindow>;
    function Other() { other = useMainWindow('session-111222333'); return null; }
    await mount(<Main open={['987654321', '111222333']} />);
    await mount(<Viewer />);
    await mount(<Other />);
    services.connectTicket.mockImplementation((async (_: string | null, id: string) => `ticket for ${id}`) as never);
    // In step, as after a network that dropped for both.
    expect(await Promise.all([viewer.services.connectTicket('t', '987654321'), other.services.connectTicket('t', '111222333')]))
      .toEqual(['ticket for 987654321', 'ticket for 111222333']);
    services.connectTicket.mockImplementation(async () => 'ticket');
  });

  it('goes on without a name when the main window does not answer', async () => {
    vi.useFakeTimers();
    await mount(<Viewer />);
    const token = viewer.services.ensureFreshToken();
    const password = expect(viewer.services.savedPassword('m')).rejects.toThrow();
    await act(async () => { await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS); });
    expect(await token).toBeNull();
    await password;
  });

  it('answers only session windows, and only what it offers', async () => {
    await mount(<Main open={[]} />);
    const ask = async (from: string, fn: string) => {
      bus.log = [];
      await act(async () => { bus.on.filter(e => e.name === 'session-call').forEach(e => e.cb({ payload: { from, id: 1, fn, args: [] } })); });
      return bus.log;
    };
    expect(await ask('hostbar', 'ensureFreshToken')).toEqual([]);
    const errors: unknown[] = [];
    bus.on.push({ name: 'session-answer', cb: e => errors.push(e.payload) });
    await ask('session-1', 'constructor');
    expect(errors).toEqual([{ id: 1, error: 'unknown: constructor' }]);
    expect(sessionOf('main')).toBeNull();
    expect(sessionOf('session-12')).toBe('12');
  });
});

describe('the window itself', () => {
  beforeEach(() => { vi.stubGlobal('WebSocket', class { close() {} send() {} }); });

  it('asks for the password under the machine name, with its own frame, and closes', async () => {
    await mount(<Main />);
    await mount(<SessionWindow peerId="987654321" />);
    await vi.waitFor(() => expect(document.body.textContent).toContain('Reception PC'));
    expect(services.savedPassword).toHaveBeenCalledWith('m');
    expect(document.body.querySelector('[data-tauri-drag-region] [aria-label="Close"]')).not.toBeNull();
    expect(services.report).toHaveBeenCalledWith('987654321', 'connecting');
    const cancel = [...document.body.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!;
    await act(async () => { cancel.click(); });
    expect(win.close).toHaveBeenCalledTimes(1);
    // Closed from the taskbar: ends the same way, with nothing left to do.
    await act(async () => { win.closing!(); });
  });

  it('speaks the language of the main window', async () => {
    await mount(<Main shared={{ ...SHARED, language: 'ro' }} />);
    await mount(<SessionWindow peerId="987654321" />);
    expect(i18n.language).toBe('ro');
  });
});

describe('what a session starts with', () => {
  it('follows the settings, and a value it does not know reads as the default', () => {
    expect(sessionPrefs(DEFAULT_SETTINGS)).toEqual(DEFAULT_PREFS);
    const set = { ...DEFAULT_SETTINGS, image_quality: 'best', view_mode: 'stretch', open_sessions_full_screen: true, play_sound: false, cmd_as_ctrl: false };
    expect(sessionPrefs(set)).toEqual({ quality: PRESETS.good, videoFormat: 'auto', viewMode: 'stretch', fullScreen: true, sound: false, clipboard: true, cmdAsCtrl: false });
    expect(sessionPrefs({ ...DEFAULT_SETTINGS, image_quality: 'ultra', view_mode: '' })).toEqual(DEFAULT_PREFS);
  });
});
