// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import './i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.6.19' }));
const bus = vi.hoisted(() => ({ on: new Map<string, Array<(e: { payload: unknown }) => void>>(), emitTo: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    bus.on.set(name, [...(bus.on.get(name) ?? []), cb]);
    return () => bus.on.set(name, (bus.on.get(name) ?? []).filter(f => f !== cb));
  }),
  emit: vi.fn(), emitTo: bus.emitTo,
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: vi.fn(async () => () => {}), minimize: vi.fn(), toggleMaximize: vi.fn(),
    close: vi.fn(), isMaximized: vi.fn(async () => false), onResized: vi.fn(async () => () => {}),
  }),
}));

import App from './App';

let root: Root;
let host: HTMLDivElement;
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(async () => {
  localStorage.clear();
  bus.emitTo.mockClear();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) =>
    cmd === 'clipboard_native' ? true : cmd === 'get_visitor' ? null : cmd === 'get_settings' ? { access_mode: 'full' } : cmd === 'start_agent' || cmd === 'get_agent_status'
      ? { running: true, peer_id: '123456789', approval_status: 'approved', server_url: 'http://server.example', access_mode: 'full', password: 'pw' }
      : {});
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    const u = String(url);
    if (u.endsWith('/auth/login')) return ok({ access_token: 'a', refresh_token: 'r' });
    if (u.endsWith('/auth/refresh')) return ok({ access_token: 'a', refresh_token: 'r' });
    if (u.endsWith('/users/me')) return ok({ id: '1', email: 'ana@example.com', name: 'Ana' });
    if (u.endsWith('/machines')) return ok([{ id: 'm', peer_id: '987654321', name: 'Reception PC', os: null, is_online: true, last_seen_at: null, company_id: null, location_id: null, approval_status: 'approved', agent_version: null, uninstalled_at: null }]);
    return ok([]);
  }));
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => { root = createRoot(host); root.render(<App />); });
  await vi.waitFor(() => expect(text()).toContain('123 456 789'));
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const text = () => document.body.textContent ?? '';
const tell = (name: string, payload: unknown) => act(async () => { bus.on.get(name)?.forEach(cb => cb({ payload })); });
const called = (cmd: string) => invoke.mock.calls.filter(c => c[0] === cmd).map(c => c[1]);
const tray = () => (called('set_tray_menu').slice(-1)[0] as { items: Array<{ id: string; label?: string; checked?: boolean }> }).items;
const named = (name: string) => [...document.body.querySelectorAll('button')]
  .find(b => (b.getAttribute('aria-label') ?? b.textContent) === name) as HTMLButtonElement;
const fill = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('the app around the home screen', () => {
  it('opens settings from the menu and from this PC, with a way back', async () => {
    await act(async () => { named('Settings').click(); });
    expect(document.querySelector('nav [aria-current="page"]')?.textContent).toContain('General');
    await act(async () => { named('Back').click(); });
    await act(async () => { named('Details').click(); });
    await act(async () => { named('Set up').click(); });
    expect(document.querySelector('nav [aria-current="page"]')?.textContent).toContain('Access');
  });

  it('signs in from the menu and fills the list, opening no session', async () => {
    await act(async () => { named('Sign in').click(); });
    fill(document.body.querySelector('input[type="email"]')!, 'ana@example.com');
    fill(document.body.querySelector('input[type="password"]')!, 'pw');
    await act(async () => { document.body.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(text()).toContain('Reception PC'));
    expect(document.body.querySelector('input[type="email"]')).toBeNull();
    expect(document.body.querySelector('[role="tab"]')).toBeNull();
  });

  const signIn = async () => {
    await act(async () => { named('Sign in').click(); });
    fill(document.body.querySelector('input[type="email"]')!, 'ana@example.com');
    fill(document.body.querySelector('input[type="password"]')!, 'pw');
    await act(async () => { document.body.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(named('Connect to Reception PC')).toBeDefined());
  };

  it('opens each session in a window of its own and shares the account with it', async () => {
    await signIn();
    await act(async () => { named('Connect to Reception PC').click(); });
    expect(called('open_session_window')).toEqual([{ peerId: '987654321', title: 'Reception PC' }]);
    expect(named('Home')).toBeUndefined();
    const shared = () => (bus.emitTo.mock.calls as unknown as Array<[string, string, { user: unknown; signalingUrl: string }]>)
      .filter(c => c[0] === 'session-987654321' && c[1] === 'session-shared');
    expect(shared().slice(-1)[0][2]).toMatchObject({ user: { email: 'ana@example.com' }, signalingUrl: 'ws://server.example/ws' });
    await tell('session-closed', '987654321');
    const sent = shared().length;
    await act(async () => { named('Connect to Reception PC').click(); });
    expect(shared().length).toBeGreaterThan(sent);
  });

  it('signs in here when a session window asks for another account', async () => {
    await tell('session-call', { from: 'session-987654321', id: 7, fn: 'signIn', args: [] });
    expect(document.body.querySelector('input[type="email"]')).not.toBeNull();
    expect(called('focus_main_window')).toHaveLength(1);
    expect(bus.emitTo).toHaveBeenCalledWith('session-987654321', 'session-answer', { id: 7, value: undefined });
  });

  it('keeps the tray menu true and does what is picked from it', async () => {
    localStorage.setItem('pd_recent_connections', JSON.stringify([{ peerId: '987654321', lastConnected: 1 }]));
    await tell('visitor', { remote_ip: '203.0.113.7', name: 'Maria', since: 1, control: true, paused: false });
    expect(tray().map(i => i.id)).toEqual(['visitor', 'take', 'end', 'line-1', 'id', 'copy', 'access', 'line-2', 'open:987654321', 'line-3', 'show', 'settings', 'quit']);
    await tell('tray-action', 'take');
    expect(called('set_visitor_paused')).toEqual([{ paused: true }]);
    await tell('tray-action', 'end');
    expect(called('end_visitor_session')).toHaveLength(1);
    await tell('tray-action', 'copy');
    expect(called('clipboard_write_text')).toEqual([{ text: 'PeerDesk ID: 123 456 789\nPassword: pw' }]);
    await tell('tray-action', 'access');
    expect(tray().find(i => i.id === 'access')?.checked).toBe(false);
    expect(localStorage.getItem('pd-last-access')).toBe('full');
    // Signed out, with a server: the machine asks for its password, no
    // account is needed, so the session opens straight away.
    await tell('tray-action', 'open:987654321');
    expect(called('focus_main_window')).toHaveLength(1);
    expect(called('open_session_window')).toEqual([{ peerId: '987654321', title: '987 654 321' }]);
    expect(document.body.querySelector('input[type="email"]')).toBeNull();
    await tell('visitor', null);
    expect(tray()[0].id).toBe('id');
  });
});

describe('a setup link opened from a browser', () => {
  /** The link the app holds (setup_link.rs), handed over once. */
  const hold = (url: string) => {
    const before = invoke.getMockImplementation()!;
    let held: string | null = url;
    invoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'take_setup_link') return before(cmd, args);
      const out = held; held = null; return out;
    });
  };
  const LINK = 'peerdesk://setup?server=https%3A%2F%2Fdesk.example.com&api_token=AB12-CD34';

  it('asks first, names the server and the one it leaves, then joins it', async () => {
    hold(LINK);
    await tell('setup-link', null);
    expect(text()).toContain('desk.example.com');
    expect(text()).toContain('now joined to server.example');
    expect(called('apply_config_link')).toEqual([]);
    await act(async () => { named('Join').click(); });
    expect(called('apply_config_link')).toEqual([{ url: LINK }]);
    expect(text()).not.toContain('Join this computer');
  });

  it('changes nothing when cancelled', async () => {
    hold(LINK);
    await tell('setup-link', null);
    await act(async () => { named('Cancel').click(); });
    expect(text()).not.toContain('Join this computer');
    expect(called('apply_config_link')).toEqual([]);
  });

  // Any web page can open a link: one that would set a password is not
  // offered at all.
  it('does not offer a link that sets a password', async () => {
    hold(LINK + '&password=known');
    await tell('setup-link', null);
    expect(text()).not.toContain('Join this computer');
    expect(text()).toContain('cannot be opened from a browser');
    expect(called('apply_config_link')).toEqual([]);
  });
});
