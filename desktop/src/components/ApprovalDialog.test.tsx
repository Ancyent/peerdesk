// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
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

const from = () => document.body.querySelector('[data-testid="approval-from"]')?.textContent;
const can = () => [...document.body.querySelectorAll('[data-testid="approval-can"] li')].map(li => li.textContent!.split('.').pop());
const click = (label: string) => act(() => {
  [...document.body.querySelectorAll('button')].find(b => b.textContent === `viewer:approval.${label}`)!.click();
});
const CAN = { input: true, file_transfer: false, terminal: true, clipboard: true, audio: false };
const ASKS = { viewer_id: 'v1', remote_ip: '203.0.113.7' };
beforeEach(() => { invokeMock.mockResolvedValue(null); });

describe('ApprovalDialog', () => {
  it('says which password they used, when the host said', async () => {
    await render();
    request({ ...ASKS, profile: 'attended' });
    expect(from()).toBe('viewer:approval.from.attended');
    click('reject');
    request({ ...ASKS, profile: 'something-new' });
    expect(from()).toBe('viewer:approval.from.unknown');
    expect(can()).toEqual([]);
  });

  it('names who is asking only when they signed in', async () => {
    await render();
    request({ ...ASKS, name: 'Maria Ionescu' });
    expect(document.body.querySelector('h1')?.textContent).toBe('viewer:approval.titleName');
    click('reject');
    request({ ...ASKS, name: null });
    expect(document.body.querySelector('h1')?.textContent).toBe('viewer:approval.title');
  });

  it('lists only what they will really be able to do', async () => {
    await render();
    request({ ...ASKS, can: CAN });
    expect(can()).toEqual(['see', 'input', 'clipboard']);
    click('accept');
    expect(invokeMock).toHaveBeenCalledWith('respond_approval', { viewerId: 'v1', answer: 'allow' });
  });

  it('lets them in only to watch, and forgets that choice for the next one', async () => {
    await render();
    request({ ...ASKS, can: CAN });
    act(() => { (document.body.querySelector('input[type="checkbox"]') as HTMLInputElement).click(); });
    expect(can()).toEqual(['see', 'clipboard']);
    click('accept');
    expect(invokeMock).toHaveBeenCalledWith('respond_approval', { viewerId: 'v1', answer: 'watch' });
    request({ ...ASKS, viewer_id: 'v2', can: CAN });
    expect(can()).toContain('input');
    click('reject');
    request({ ...ASKS, viewer_id: 'v3', can: { ...CAN, input: false } });
    expect(document.body.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('says nobody answered, not that they were declined, when the time runs out', async () => {
    vi.useFakeTimers();
    try {
      await render();
      request(ASKS);
      await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
      expect(invokeMock).not.toHaveBeenCalledWith('respond_approval', expect.anything());
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(invokeMock).toHaveBeenCalledWith('respond_approval', { viewerId: 'v1', answer: 'unanswered' });
      expect(invokeMock.mock.calls.filter(c => c[0] === 'respond_approval')).toHaveLength(1);
      expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('is an alert dialog that sits above the shared Modal and focuses Reject', async () => {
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
    await render();
    request({ viewer_id: 'v1', remote_ip: '203.0.113.7' });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(invokeMock).toHaveBeenCalledWith('respond_approval', { viewerId: 'v1', answer: 'decline' });
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  });
});
