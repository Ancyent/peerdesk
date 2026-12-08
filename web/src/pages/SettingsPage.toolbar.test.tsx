// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import i18n from '../i18n';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    api: {
      ...actual.api,
      users: { ...actual.api.users, update: vi.fn() },
    },
  };
});

vi.mock('../auth/useAuth', () => ({ useAuth: vi.fn() }));

import { api, ApiError } from '../api/client';
import { useAuth } from '../auth/useAuth';
import { SettingsPage } from './SettingsPage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const updateUser = vi.fn();

function mount(toolbar_position: string | null) {
  vi.mocked(useAuth).mockReturnValue({
    user: { id: '1', email: 'a@b.com', name: 'A', created_at: '', toolbar_position },
    accessToken: 'tok-123',
    updateUser,
  } as unknown as ReturnType<typeof useAuth>);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider><SettingsPage /></NotifyProvider>); });
}

const group = () => container!.querySelector('[data-testid="toolbar-position"]')!;
const optionButton = (label: string) =>
  Array.from(group().querySelectorAll('button')).find(b => b.textContent?.includes(label))!;

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage('en');
  vi.mocked(api.users.update).mockReset();
  updateUser.mockReset();
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
});

describe('SettingsPage toolbar position', () => {
  it('offers all four edges', () => {
    mount(null);
    const labels = Array.from(group().querySelectorAll('button')).map(b => b.textContent?.trim());
    expect(labels).toEqual(['Top', 'Left', 'Bottom', 'Right']);
  });

  it('marks the left edge as current when the user never chose', () => {
    mount(null);
    expect(optionButton('Left').getAttribute('aria-checked')).toBe('true');
    for (const other of ['Top', 'Bottom', 'Right']) {
      expect(optionButton(other).getAttribute('aria-checked')).toBe('false');
    }
  });

  it('marks the stored edge as current', () => {
    mount('bottom');
    expect(optionButton('Bottom').getAttribute('aria-checked')).toBe('true');
    expect(optionButton('Left').getAttribute('aria-checked')).toBe('false');
  });

  it('saves the choice on the user and applies it at once', async () => {
    vi.mocked(api.users.update).mockResolvedValue({ id: '1', email: 'a@b.com', name: 'A', created_at: '', toolbar_position: 'bottom' });
    mount('left');
    await act(async () => { optionButton('Bottom').click(); });
    expect(updateUser).toHaveBeenCalledWith({ toolbar_position: 'bottom' });
    expect(api.users.update).toHaveBeenCalledWith('tok-123', { toolbar_position: 'bottom' });
    expect(updateUser).toHaveBeenCalledTimes(1);
  });

  it('does not write when the current edge is picked again', async () => {
    mount('top');
    await act(async () => { optionButton('Top').click(); });
    expect(api.users.update).not.toHaveBeenCalled();
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('rolls back and says so when the server refuses', async () => {
    vi.mocked(api.users.update).mockRejectedValue(new ApiError(400, 'Unsupported toolbar position'));
    mount('right');
    await act(async () => { optionButton('Top').click(); });
    expect(updateUser).toHaveBeenNthCalledWith(1, { toolbar_position: 'top' });
    expect(updateUser).toHaveBeenNthCalledWith(2, { toolbar_position: 'right' });
    expect(container!.textContent).toContain('Unsupported toolbar position');
  });
});
