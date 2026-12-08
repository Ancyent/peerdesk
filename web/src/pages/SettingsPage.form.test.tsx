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
      users: { ...actual.api.users, update: vi.fn(), changePassword: vi.fn() },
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

function mount() {
  vi.mocked(useAuth).mockReturnValue({
    user: { id: '1', email: 'a@b.com', name: 'A', created_at: '', toolbar_position: null },
    accessToken: 'tok-123',
    updateUser: vi.fn(),
  } as unknown as ReturnType<typeof useAuth>);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider><SettingsPage /></NotifyProvider>); });
}

const buttonByText = (text: string) =>
  [...container!.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
const inputByLabel = (text: string) =>
  [...container!.querySelectorAll('label')].find(l => l.textContent?.startsWith(text))!.querySelector('input')!;
const type = (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
};

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage('en');
  vi.mocked(api.users.update).mockReset();
  vi.mocked(api.users.changePassword).mockReset();
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

describe('SettingsPage theme choice', () => {
  const group = () => container!.querySelector('[data-testid="theme-choice"]')!;
  const radios = () => [...group().querySelectorAll<HTMLElement>('[role="radio"]')];

  it('is a labelled radio group with one checked radio and one tab stop', () => {
    mount();
    expect(group().getAttribute('role')).toBe('radiogroup');
    const labelId = group().getAttribute('aria-labelledby')!;
    expect(document.getElementById(labelId)!.textContent).toBe('Theme');
    expect(radios().map(r => r.textContent)).toEqual(['System', 'Light', 'Dark']);
    expect(radios().filter(r => r.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(radios().filter(r => r.tabIndex === 0)).toHaveLength(1);
  });

  it('moves the choice with the arrow keys', () => {
    mount();
    const checked = () => radios().find(r => r.getAttribute('aria-checked') === 'true')!;
    const start = radios().indexOf(checked());
    act(() => { checked().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
    const next = radios()[(start + 1) % 3];
    expect(next.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(next);
  });
});

describe('SettingsPage profile and password', () => {
  it('labels every field', () => {
    mount();
    for (const label of ['Name', 'Email', 'Current password', 'New password', 'Confirm']) {
      expect(inputByLabel(label), label).not.toBeNull();
    }
    expect(container!.querySelector('select')!.labels?.[0]?.textContent).toBe('Interface language');
  });

  it('confirms a saved profile with a toast', async () => {
    vi.mocked(api.users.update).mockResolvedValue({ id: '1', email: 'a@b.com', name: 'B', created_at: '' });
    mount();
    type(inputByLabel('Name'), 'B');
    await act(async () => { buttonByText('Save').click(); });
    expect(api.users.update).toHaveBeenCalledWith('tok-123', { name: 'B', email: 'a@b.com' });
    expect(document.querySelector('[data-testid="toast"]')!.textContent).toContain('Saved!');
  });

  it('shows a refused save as an inline alert, not a toast', async () => {
    vi.mocked(api.users.update).mockRejectedValue(new ApiError(400, 'Email already in use'));
    mount();
    await act(async () => { buttonByText('Save').click(); });
    expect(container!.querySelector('[role="alert"]')!.textContent).toContain('Email already in use');
    expect(document.querySelector('[data-testid="toast"]')).toBeNull();
  });

  it('checks the new password before sending it, inline', async () => {
    mount();
    type(inputByLabel('New password'), 'abcdefgh');
    type(inputByLabel('Confirm'), 'different');
    await act(async () => { buttonByText('Change password').click(); });
    expect(container!.querySelector('[role="alert"]')!.textContent).toContain("Passwords don't match");
    expect(api.users.changePassword).not.toHaveBeenCalled();
  });

  it('confirms a changed password with a toast and clears the fields', async () => {
    vi.mocked(api.users.changePassword).mockResolvedValue(undefined as never);
    mount();
    type(inputByLabel('Current password'), 'old-password');
    type(inputByLabel('New password'), 'new-password');
    type(inputByLabel('Confirm'), 'new-password');
    await act(async () => { buttonByText('Change password').click(); });
    expect(api.users.changePassword).toHaveBeenCalledWith('tok-123', 'old-password', 'new-password');
    expect(document.querySelector('[data-testid="toast"]')!.textContent).toContain('Password changed!');
    expect(inputByLabel('New password').value).toBe('');
  });
});
