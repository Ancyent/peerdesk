// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import i18n from '../i18n';
import { HomeScreen } from './HomeScreen';
import { DEFAULT_SETTINGS, type AgentStatus } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const agentStatus = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../context/AppContext', () => ({
  useAgentContext: () => ({ status: agentStatus.current, loading: false, start: vi.fn(), refresh: vi.fn() }),
  useSettingsContext: () => ({ settings: DEFAULT_SETTINGS, updateSetting: vi.fn() }),
}));

const BASE: AgentStatus = {
  running: true,
  peer_id: '123456789',
  approval_status: 'approved',
  server_url: 'http://example.test',
  access_mode: 'full',
  password: 'abc123',
  password_set: true,
  managed_by_service: null,
};

const MANAGED_EN = 'Managed by the PeerDesk service. The password is set by your administrator.';
const STOPPED_EN = 'The PeerDesk service is not running.';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(status: AgentStatus) {
  agentStatus.current = status;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider><ConfirmProvider><HomeScreen onConnect={() => {}} /></ConfirmProvider></NotifyProvider>); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  vi.mocked(invoke).mockReset();
});

const text = () => document.body.textContent ?? '';
const resetButton = () => document.body.querySelector('button[aria-label="Reset password"]');
const copyButton = () => document.body.querySelector('button[aria-label="Copy password"]') as HTMLButtonElement;
const flushAll = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const ACCESS_MODE_EN = 'Access mode';

describe('HomeScreen and the Windows service', () => {
  it('shows service-managed notice and hides reset when managed_by_service is "running"', () => {
    render({ ...BASE, password: null, managed_by_service: 'running' });
    expect(text()).toContain('123 456 789');
    expect(text()).toContain(MANAGED_EN);
    expect(text()).not.toContain(STOPPED_EN);
    expect(resetButton()).toBeNull();
    expect(text()).not.toContain(ACCESS_MODE_EN);
  });

  it('shows stopped warning when "stopped"', () => {
    render({ ...BASE, running: false, password: null, managed_by_service: 'stopped' });
    expect(text()).toContain(MANAGED_EN);
    expect(text()).toContain(STOPPED_EN);
    expect(resetButton()).toBeNull();
  });

  it('shows the managed notice even before the service has reported an ID', () => {
    render({ ...BASE, peer_id: '', password: null, managed_by_service: 'running' });
    expect(text()).toContain(MANAGED_EN);
    expect(text()).not.toContain('Start Agent');
  });

  it('unchanged when null', () => {
    render(BASE);
    expect(text()).toContain('123 456 789');
    expect(text()).not.toContain(MANAGED_EN);
    expect(text()).not.toContain(STOPPED_EN);
    expect(resetButton()).not.toBeNull();
    expect(text()).toContain(ACCESS_MODE_EN);
  });

  it('the notice resolves from the settings namespace too (AccountSettings, PermissionsSettings)', () => {
    expect(i18n.getFixedT('en', 'settings')('home:serviceManaged')).toBe(MANAGED_EN);
    const ro = i18n.getFixedT('ro', 'settings')('home:serviceManaged');
    expect(ro).toBe(i18n.getFixedT('ro', 'home')('serviceManaged'));
    expect(ro).not.toBe(MANAGED_EN);
  });
});

describe('HomeScreen password reset', () => {
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const REPLACE_TITLE_EN = 'Replace the permanent password?';

  it('generates a new password at once while the generated one is in use', async () => {
    vi.mocked(invoke).mockResolvedValue('newpw234');
    render(BASE);
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flush();
    expect(text()).not.toContain(REPLACE_TITLE_EN);
    expect(invoke).toHaveBeenCalledWith('reset_password');
    expect(text()).toContain('newpw234');
  });

  it('asks before replacing a permanent password, and keeps it on cancel', async () => {
    render({ ...BASE, password: null, password_set: true });
    expect(text()).toContain('permanent password (not shown)');
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flush();
    expect(text()).toContain(REPLACE_TITLE_EN);
    await act(async () => { (document.body.querySelector('[data-testid="confirm-cancel"]') as HTMLButtonElement).click(); });
    await flush();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('replaces a permanent password once confirmed', async () => {
    vi.mocked(invoke).mockResolvedValue('newpw234');
    render({ ...BASE, password: null, password_set: true });
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flush();
    await act(async () => { (document.body.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith('reset_password');
  });
});

describe('HomeScreen controls', () => {
  it('labels every icon-only password button, and tells reset apart from copy', () => {
    render(BASE);
    for (const name of ['Show', 'Copy password', 'Reset password']) {
      expect(document.body.querySelector(`button[aria-label="${name}"]`), name).not.toBeNull();
    }
    const reset = resetButton() as HTMLButtonElement;
    expect(reset.style.color).toBe('var(--red)');
    expect(copyButton().style.color).not.toBe('var(--red)');
  });

  it('labels the remote ID field', () => {
    render(BASE);
    const input = document.body.querySelector('input') as HTMLInputElement;
    expect(input.closest('label')?.textContent).toContain('Remote machine ID');
  });

  it('colours the approval pill by status', () => {
    render({ ...BASE, approval_status: 'denied' });
    expect(document.body.querySelector('[data-tone="bad"]')?.textContent).toContain('Denied');
  });
});

describe('HomeScreen feedback', () => {
  const writeText = vi.fn();
  beforeEach(() => {
    writeText.mockReset();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  it('says so when generating a new password fails', async () => {
    vi.mocked(invoke).mockRejectedValue('agent unreachable');
    render(BASE);
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flushAll();
    expect(text()).toContain('Could not generate a new password');
  });

  it('confirms a copied password', async () => {
    writeText.mockResolvedValue(undefined);
    render(BASE);
    await act(async () => { copyButton().click(); });
    await flushAll();
    expect(writeText).toHaveBeenCalledWith('abc123');
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('Copied');
  });

  it('says so when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(BASE);
    await act(async () => { copyButton().click(); });
    await flushAll();
    expect(text()).toContain('Could not copy to the clipboard');
  });
});
