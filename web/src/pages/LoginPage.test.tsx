// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  login: vi.fn(), loginCode: vi.fn(), me: vi.fn(),
}));
vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/client')>();
  return {
    ...real,
    api: {
      ...real.api,
      auth: { ...real.api.auth, login: mocks.login, loginCode: mocks.loginCode, listAccounts: async () => [] },
      users: { ...real.api.users, me: mocks.me },
    },
  };
});

import { ApiError } from '../api/client';
import { AuthProvider } from '../auth/AuthContext';
import { getTokens } from '@pd/auth';
import { LoginPage } from './LoginPage';

let root: Root;
let host: HTMLDivElement;
const input = (sel: string) => host.querySelector<HTMLInputElement>(sel);
const type = async (sel: string, value: string) => {
  await act(async () => {
    const el = input(sel)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const CODE = 'input[autocomplete="one-time-code"]';
const submit = () => act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });

beforeEach(async () => {
  localStorage.clear(); sessionStorage.clear();
  mocks.login.mockReset(); mocks.loginCode.mockReset();
  mocks.me.mockReset().mockResolvedValue({ id: 'u', email: 'ana@example.com', name: 'Ana' });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(<AuthProvider><LoginPage onGoRegister={() => {}} /></AuthProvider>); });
  await type('input[type="email"]', 'ana@example.com');
  await type('input[type="password"]', 'secret12');
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('LoginPage', () => {
  it('signs in with the password alone when that is all the account wants', async () => {
    mocks.login.mockResolvedValue({ access_token: 'a', refresh_token: 'r', token_type: 'bearer' });
    await submit();
    expect(mocks.login).toHaveBeenCalledWith('ana@example.com', 'secret12', true);
    expect(getTokens()).toMatchObject({ access: 'a', refresh: 'r' });
    expect(input(CODE)).toBeNull();
  });

  it('asks for the code the account wants, and keeps no session until it is right', async () => {
    mocks.login.mockResolvedValue({ access_token: '', refresh_token: '', token_type: 'bearer', requires_2fa: true, temp_token: 'tmp' });
    await submit();
    expect(input(CODE)).not.toBeNull();
    expect(document.activeElement).toBe(input(CODE));
    expect(getTokens()).toBeNull();

    mocks.loginCode.mockRejectedValueOnce(new ApiError(401, 'Invalid TOTP code'));
    await type(CODE, '111 111');
    await submit();
    expect(mocks.loginCode).toHaveBeenCalledWith('tmp', '111111', true);
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('That code is not right');
    expect(input(CODE)!.value).toBe('');
    expect(getTokens()).toBeNull();

    mocks.loginCode.mockResolvedValueOnce({ access_token: 'a2', refresh_token: 'r2', token_type: 'bearer' });
    await type(CODE, '222222');
    await submit();
    expect(getTokens()).toMatchObject({ access: 'a2', refresh: 'r2' });
  });

  it('forgets the code field when another account is typed', async () => {
    mocks.login.mockResolvedValue({ access_token: '', refresh_token: '', token_type: 'bearer', requires_2fa: true, temp_token: 'tmp' });
    await submit();
    await type('input[type="email"]', 'mihai@example.com');
    expect(input(CODE)).toBeNull();
  });
});
