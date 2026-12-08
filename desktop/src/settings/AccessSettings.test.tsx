// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import { AccessSettings } from './AccessSettings';
import { DEFAULT_SETTINGS } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(ui: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider>{ui}</NotifyProvider>); });
}

beforeEach(() => { invokeMock.mockResolvedValue(null); });

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  invokeMock.mockReset();
});

function findByText(text: string): Element | null {
  const all = document.body.querySelectorAll('*');
  for (const el of Array.from(all)) {
    if (el.children.length === 0 && el.textContent === text) return el;
  }
  return null;
}

describe('AccessSettings', () => {
  it('offers the access mode and incoming-request controls', () => {
    render(<AccessSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(findByText('settings:access.modes.full.label')).not.toBeNull();
    expect(findByText('settings:access.showApprovalDialog.label')).not.toBeNull();
    expect(findByText('home:serviceManaged')).toBeNull();
  });

  it('hides the controls behind the service notice when the service manages the host', () => {
    render(<AccessSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} managedByService="running" />);
    expect(findByText('home:serviceManaged')).not.toBeNull();
    for (const label of [
      'settings:access.modes.full.label',
      'settings:access.modes.noIncoming.label',
      'settings:access.showApprovalDialog.label',
      'settings:access.lockScreenAfterSession.label',
      'settings:access.autoDisconnect.label',
    ]) {
      expect(findByText(label)).toBeNull();
    }
  });

  it('offers the access modes as a radio group that saves the pick', () => {
    const updateSetting = vi.fn();
    render(<AccessSettings settings={DEFAULT_SETTINGS} updateSetting={updateSetting} />);
    const group = document.body.querySelector('[role="radiogroup"]')!;
    const radios = Array.from(group.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
    expect(radios.map(r => r.dataset.value)).toEqual(['full', 'view_only', 'no_incoming']);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    act(() => { radios[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    expect(updateSetting).toHaveBeenCalledWith('access_mode', 'view_only');
  });

  it('offers the permanent password form when the app hosts itself', () => {
    render(<AccessSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} password="gen23456" passwordSet />);
    expect(findByText('settings:access.password.statusGenerated')).not.toBeNull();
    expect(document.body.querySelectorAll('input[type="password"]').length).toBe(2);
    // The old "coming soon" stub is gone.
    expect(findByText('common:comingSoon')).toBeNull();
  });

  it('shows the administrator command instead of the form when the service manages the host', async () => {
    invokeMock.mockResolvedValue('& "C:\\Program Files\\PeerDesk\\peerdesk-agent.exe" --set-password');
    render(<AccessSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} managedByService="running" />);
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(invokeMock).toHaveBeenCalledWith('service_password_command');
    expect(findByText('settings:access.password.serviceIntro')).not.toBeNull();
    expect(document.body.querySelector('[data-testid="service-password-command"]')?.textContent)
      .toContain('--set-password');
    expect(document.body.querySelectorAll('input[type="password"]').length).toBe(0);
  });
});
