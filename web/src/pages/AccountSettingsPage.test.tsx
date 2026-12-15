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

const choice = (days: number) => [...document.querySelectorAll<HTMLButtonElement>('[data-pd-seg] > button')]
  .find(b => b.textContent === String(days));

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  get.mockReset();
  update.mockReset();
  refresh.mockReset();
});

describe('AccountSettingsPage', () => {
  it('shows the current threshold as the picked choice, with no number to type', async () => {
    get.mockResolvedValue({ inactive_after_days: 30 });
    await render();
    expect(document.querySelector('input[type="number"]')).toBeNull();
    expect(choice(30)!.getAttribute('aria-pressed')).toBe('true');
    expect(choice(90)!.getAttribute('aria-pressed')).toBe('false');
  });

  it('saves a new threshold as soon as it is picked', async () => {
    get.mockResolvedValue({ inactive_after_days: 30 });
    update.mockResolvedValue({ inactive_after_days: 90 });
    await render();
    await act(async () => { choice(90)!.click(); });
    expect(update).toHaveBeenCalledWith('tok', { inactive_after_days: 90 });
    expect(choice(90)!.getAttribute('aria-pressed')).toBe('true');
    expect(refresh).toHaveBeenCalled();
  });

  it('keeps a value saved earlier that is not one of the choices', async () => {
    get.mockResolvedValue({ inactive_after_days: 45 });
    await render();
    expect(choice(45)!.getAttribute('aria-pressed')).toBe('true');
  });

  it('stays on the saved value when the server refuses', async () => {
    get.mockResolvedValue({ inactive_after_days: 30 });
    update.mockRejectedValue(new Error('nope'));
    await render();
    await act(async () => { choice(7)!.click(); });
    expect(choice(30)!.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
  });
});
