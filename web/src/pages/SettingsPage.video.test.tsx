// @vitest-environment happy-dom
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import { VIDEO_FORMAT_KEY } from '@pd/viewer';
import i18n from '../i18n';

vi.mock('../auth/useAuth', () => ({ useAuth: vi.fn() }));

import { useAuth } from '../auth/useAuth';
import { SettingsPage } from './SettingsPage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const choices = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="video-format"] button')];
const picked = () => choices().filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.textContent);

beforeEach(async () => {
  localStorage.clear();
  await i18n.changeLanguage('en');
  vi.mocked(useAuth).mockReturnValue({ user: null, accessToken: null, updateUser: vi.fn() } as unknown as ReturnType<typeof useAuth>);
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() => { root.render(<NotifyProvider><SettingsPage /></NotifyProvider>); });
});

afterEach(() => {
  act(() => { root.unmount(); });
  document.body.replaceChildren();
});

it('keeps the video format in this browser, automatic until chosen', () => {
  expect(choices().map(b => b.textContent)).toEqual(['Automatic', 'H.264']);
  expect(picked()).toEqual(['Automatic']);
  act(() => { choices()[1].click(); });
  expect(picked()).toEqual(['H.264']);
  expect(localStorage.getItem(VIDEO_FORMAT_KEY)).toBe('h264');
});
