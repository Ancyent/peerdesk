// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import { ApprovalDialog } from './ApprovalDialog';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

// Captures the `approval-request` handler so a test can deliver the event.
const listeners = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());
vi.mock('@tauri-apps/api/event', () => ({
  listen: (name: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(name, cb);
    return Promise.resolve(() => listeners.delete(name));
  },
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<NotifyProvider><ApprovalDialog /></NotifyProvider>);
    await Promise.resolve();
  });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  invokeMock.mockReset();
  listeners.clear();
});

function request(payload: Record<string, unknown>) {
  act(() => { listeners.get('approval-request')!({ payload }); });
}

const profileLine = () => document.body.querySelector('[data-testid="approval-profile"]');

describe('ApprovalDialog', () => {
  it('tells the host which permissions an attended session gets', async () => {
    invokeMock.mockResolvedValue(null);
    await render();
    request({ viewer_id: 'v1', remote_ip: '203.0.113.7', profile: 'attended' });
    expect(profileLine()?.textContent).toBe('viewer:approval.profile.attended');
  });

  it('tells the host which permissions an unattended session gets', async () => {
    invokeMock.mockResolvedValue(null);
    await render();
    request({ viewer_id: 'v1', remote_ip: '203.0.113.7', profile: 'unattended' });
    expect(profileLine()?.textContent).toBe('viewer:approval.profile.unattended');
  });

  it('says nothing about permissions when the host did not name a profile', async () => {
    invokeMock.mockResolvedValue(null);
    await render();
    request({ viewer_id: 'v1', remote_ip: '203.0.113.7' });
    expect(document.body.textContent).toContain('viewer:approval.title');
    expect(profileLine()).toBeNull();
  });

  it('ignores a profile name it does not know', async () => {
    invokeMock.mockResolvedValue(null);
    await render();
    request({ viewer_id: 'v1', remote_ip: '203.0.113.7', profile: 'something-new' });
    expect(document.body.textContent).toContain('viewer:approval.title');
    expect(profileLine()).toBeNull();
  });

  it('is an alert dialog that sits above the shared Modal and focuses Reject', async () => {
    invokeMock.mockResolvedValue(null);
    await render();
    request({ viewer_id: 'v1', remote_ip: '203.0.113.7' });
    const dialog = document.body.querySelector('[role="alertdialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog!.getAttribute('aria-modal')).toBe('true');
    const overlay = dialog!.parentElement as HTMLElement;
    // The shared Modal (Login, Confirm) is at 1200.
    expect(Number(overlay.style.zIndex)).toBeGreaterThan(1200);
    // That number only counts outside #root, which is a layer of its own.
    expect(overlay.parentElement).toBe(document.body);
    expect(document.activeElement?.textContent).toBe('viewer:approval.reject');
  });

  it('rejects on Esc', async () => {
    invokeMock.mockResolvedValue(null);
    await render();
    request({ viewer_id: 'v1', remote_ip: '203.0.113.7' });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(invokeMock).toHaveBeenCalledWith('respond_approval', { viewerId: 'v1', approved: false });
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
