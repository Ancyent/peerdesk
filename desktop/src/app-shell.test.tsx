// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import './i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.6.19' }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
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
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) =>
    cmd === 'start_agent' || cmd === 'get_agent_status'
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
const named = (name: string) => [...document.body.querySelectorAll('button')]
  .find(b => (b.getAttribute('aria-label') ?? b.textContent) === name) as HTMLButtonElement;
const fill = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('the app around the home screen', () => {
  it('opens settings from the menu, and Details on the access page, with a way back', async () => {
    await act(async () => { named('Settings').click(); });
    expect(document.querySelector('nav [aria-current="page"]')?.textContent).toContain('General');
    await act(async () => { named('← Back').click(); });
    await act(async () => { named('Details').click(); });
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

  it('shows tabs only once a session is open', async () => {
    expect(named('Home')).toBeUndefined();
    await act(async () => { named('Sign in').click(); });
    fill(document.body.querySelector('input[type="email"]')!, 'ana@example.com');
    fill(document.body.querySelector('input[type="password"]')!, 'pw');
    await act(async () => { document.body.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await vi.waitFor(() => expect(named('Connect to Reception PC')).toBeDefined());
    vi.stubGlobal('WebSocket', class { close() {} send() {} addEventListener() {} });
    await act(async () => { named('Connect to Reception PC').click(); });
    expect(named('Home')).toBeDefined();
    expect(document.body.querySelector('[role="tab"]')?.textContent).toContain('Reception PC');
  });
});
