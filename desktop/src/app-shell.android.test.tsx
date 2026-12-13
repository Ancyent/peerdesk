// @vitest-environment happy-dom
import { it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import './i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./lib/platform', () => ({ isAndroid: true, canHost: false }));
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.6.19' }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {}, emitTo: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn(), isMaximized: async () => false, onResized: async () => () => {} }),
}));
vi.mock('./auth/AuthContext', async (original) => ({
  ...(await original<object>()),
  AuthProvider: ({ children }: { children: unknown }) => children,
  useAuth: () => ({ user: { id: '1', email: 'ana@example.com' }, accessToken: null, ensureFreshToken: async () => null, connectTicket: async () => undefined }),
}));

import App from './App';

it('on a phone a session is a tab in the one window there is', async () => {
  invoke.mockImplementation(async (cmd: string) => (cmd === 'start_agent' || cmd === 'get_agent_status'
    ? { running: false, peer_id: '', approval_status: 'standalone', server_url: 'http://server.example', access_mode: 'full', password: null } : {}));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
  vi.stubGlobal('WebSocket', class { close() {} send() {} addEventListener() {} });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => { root.render(<App />); });
  const input = document.body.querySelector('[data-pd-find] input') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '987654321');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(document.body.querySelector('[role="tab"]')?.textContent).toContain('987 654 321');
  expect(invoke.mock.calls.some(c => c[0] === 'open_session_window')).toBe(false);
  act(() => root.unmount());
});
