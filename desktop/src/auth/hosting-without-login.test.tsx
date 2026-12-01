// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../i18n';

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
afterEach(() => { act(() => { root?.unmount(); }); host.remove(); document.body.innerHTML = ''; });

describe('the hosting role does not require an account', () => {
  it('starts the agent with nobody signed in', async () => {
    // THE GUARD. Every existing installation hosts with no account, including
    // headless boxes with nobody to type a password. If a change ever makes a
    // signed-in user a precondition for the agent to start, this fails.
    await act(async () => {
      root = createRoot(host);
      root.render(<App />);
    });
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(localStorage.length, 'precondition: no tokens in storage').toBe(0);
    expect(invoke).toHaveBeenCalledWith('start_agent');
  });
});
