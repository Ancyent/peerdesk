// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import '../i18n';
import { AccountSettings } from './AccountSettings';
import type { AgentStatus } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: () => Promise.resolve('0.6.15') }));

const agent = vi.hoisted(() => ({ status: null as unknown }));
vi.mock('../context/AppContext', () => ({ useAgentContext: () => ({ status: agent.status }) }));

const auth = vi.hoisted(() => ({ user: null as unknown, signOut: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));

const BASE: AgentStatus = {
  running: true,
  peer_id: '123456789',
  approval_status: 'approved',
  server_url: 'https://pd.example.test',
  access_mode: 'full',
  password: 'abc123',
  password_set: true,
  managed_by_service: null,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const writeText = vi.fn();

async function render(status: AgentStatus) {
  agent.status = status;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider><ConfirmProvider><AccountSettings /></ConfirmProvider></NotifyProvider>); });
  await flush();
}

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

beforeEach(() => {
  writeText.mockReset();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  invokeMock.mockReset();
});

const text = () => document.body.textContent ?? '';
const button = (name: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent === name) as HTMLButtonElement;

describe('AccountSettings', () => {
  it('offers sign-out only to someone signed in', async () => {
    await render(BASE);
    expect(button('Sign out')).toBeUndefined();
    act(() => { root!.unmount(); });
    auth.user = { id: '1', email: 'ana@example.com', name: 'Ana' };
    await render(BASE);
    expect(text()).toContain('Ana (ana@example.com)');
    act(() => { button('Sign out').click(); });
    expect(auth.signOut).toHaveBeenCalled();
    auth.user = null;
  });

  it('shows a new password once generated', async () => {
    invokeMock.mockResolvedValue('newpw234');
    await render(BASE);
    await act(async () => { button('Generate new password').click(); });
    await flush();
    expect(invokeMock).toHaveBeenCalledWith('reset_password');
    expect(text()).toContain('newpw234');
  });

  it('says so when generating a new password fails', async () => {
    invokeMock.mockRejectedValue('agent unreachable');
    await render(BASE);
    await act(async () => { button('Generate new password').click(); });
    await flush();
    expect(text()).toContain('Could not generate a new password');
  });

  it('confirms a copied peer ID', async () => {
    writeText.mockResolvedValue(undefined);
    await render(BASE);
    await act(async () => { button('Copy').click(); });
    await flush();
    expect(writeText).toHaveBeenCalledWith('123456789');
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Copied');
  });

  it('says so when copying the peer ID fails', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    await render(BASE);
    await act(async () => { button('Copy').click(); });
    await flush();
    expect(text()).toContain('Could not copy to the clipboard');
  });

  it('keeps the new password on screen when "Copy and close" cannot copy', async () => {
    invokeMock.mockResolvedValue('newpw234');
    writeText.mockRejectedValue(new Error('denied'));
    await render(BASE);
    await act(async () => { button('Generate new password').click(); });
    await flush();
    await act(async () => { button('Copy and close').click(); });
    await flush();
    expect(text()).toContain('newpw234');
    expect(text()).toContain('Could not copy to the clipboard');
  });

  it('closes the new password once "Copy and close" has copied it', async () => {
    invokeMock.mockResolvedValue('newpw234');
    writeText.mockResolvedValue(undefined);
    await render(BASE);
    await act(async () => { button('Generate new password').click(); });
    await flush();
    await act(async () => { button('Copy and close').click(); });
    await flush();
    expect(writeText).toHaveBeenCalledWith('newpw234');
    expect(Array.from(document.querySelectorAll('code')).some((c) => c.textContent === 'newpw234')).toBe(false);
    expect(text()).toContain('Copied');
  });
});
