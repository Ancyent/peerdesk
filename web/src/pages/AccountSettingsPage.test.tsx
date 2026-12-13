// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';

const get = vi.fn();
const update = vi.fn();

vi.mock('../api/client', () => ({
  api: { accountSettings: { get: (...a: unknown[]) => get(...a), update: (...a: unknown[]) => update(...a) } },
  ApiError: class ApiError extends Error {},
}));
vi.mock('../auth/useAuth', () => ({ useAuth: () => ({ accessToken: 'tok', role: 'admin' }) }));

const refresh = vi.fn();
vi.mock('../machines/MachinesContext', () => ({ useMachinesData: () => ({ refresh }) }));

import { AccountSettingsPage } from './AccountSettingsPage';

let root: Root | null = null;

async function render() {
  const c = document.createElement('div');
  document.body.appendChild(c);
  root = createRoot(c);
  await act(async () => { root!.render(<NotifyProvider><AccountSettingsPage /></NotifyProvider>); });
}

const input = () => document.querySelector<HTMLInputElement>('input[type="number"]')!;
const saveBtn = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Save')!;
function type(v: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(input(), v); input().dispatchEvent(new Event('input', { bubbles: true })); });
}

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  get.mockReset();
  update.mockReset();
  refresh.mockReset();
});

describe('AccountSettingsPage', () => {
  it('shows the current threshold', async () => {
    get.mockResolvedValue({ inactive_after_days: 30 });
    await render();
    expect(input().value).toBe('30');
  });

  it('saves a new threshold', async () => {
    get.mockResolvedValue({ inactive_after_days: 30 });
    update.mockResolvedValue({ inactive_after_days: 90 });
    await render();
    type('90');
    await act(async () => { saveBtn().click(); });
    expect(update).toHaveBeenCalledWith('tok', { inactive_after_days: 90 });
  });

  it('refuses 0 without calling the server', async () => {
    get.mockResolvedValue({ inactive_after_days: 30 });
    await render();
    type('0');
    await act(async () => { saveBtn().click(); });
    expect(update).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('1');
  });
});
