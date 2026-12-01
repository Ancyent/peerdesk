// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../i18n';
import { setTokens } from '@pd/auth';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: vi.fn(async () => () => {}), minimize: vi.fn(), toggleMaximize: vi.fn(),
    close: vi.fn(), isMaximized: vi.fn(async () => false), onResized: vi.fn(async () => () => {}),
  }),
}));

import App from '../App';

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'start_agent' || cmd === 'get_agent_status') {
      return { running: true, peer_id: '123456789', approval_status: 'standalone', server_url: null, access_mode: 'full', password: null };
    }
    return {}; // settings and anything else read at startup: defaults
  });
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => { act(() => { root?.unmount(); }); host.remove(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

/** No login at startup. The LoginModal goes through @pd/ui's Modal, which
 *  portals to document.body, so look there rather than in the app root. */
function expectNoSignInUi() {
  expect(document.body.querySelector('input[type="email"]'), 'no email field at startup').toBeNull();
  expect(document.body.querySelector('input[type="password"]'), 'no password field at startup').toBeNull();
  expect(document.body.querySelector('[role="dialog"]'), 'no dialog at startup').toBeNull();
}

describe('the hosting role does not require an account', () => {
  it('starts the agent with nobody signed in', async () => {
    // THE GUARD. Every existing installation hosts with no account, including
    // headless boxes with nobody to type a password. If a change ever makes a
    // signed-in user a precondition for the agent to start, this fails.
    await act(async () => {
      root = createRoot(host);
      root.render(<App />);
    });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('start_agent'));
    expect(localStorage.length, 'precondition: no tokens in storage').toBe(0);
    expectNoSignInUi();
  });

  it('starts the agent while a stored session is still being restored', async () => {
    // Tokens from an earlier run, and a server that never answers /users/me.
    // The restore runs in the background; hosting must not wait for it.
    setTokens({ access: 'stored-access', refresh: 'stored-refresh' }, true);
    const fetchMock = vi.fn((_url: unknown) => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'start_agent' || cmd === 'get_agent_status') {
        return { running: true, peer_id: '123456789', approval_status: 'standalone', server_url: 'http://server.example', access_mode: 'full', password: null };
      }
      return {};
    });
    await act(async () => {
      root = createRoot(host);
      root.render(<App />);
    });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('start_agent'));
    expectNoSignInUi();
    // The restore really is in flight (otherwise this proves nothing).
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(c => String(c[0]).endsWith('/api/users/me'))).toBe(true));
  });
});
