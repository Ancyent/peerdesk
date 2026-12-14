// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getTokens, setTokens } from '@pd/auth';
import '../i18n';
import { api } from '../api/client';
import { AuthProvider, type AuthContextValue } from './AuthContext';
import { useAuth } from './useAuth';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../config', () => ({ getConfig: () => ({ apiUrl: '' }) }));

const token = (sub: string, account: string, n = 1) =>
  `h.${btoa(JSON.stringify({ sub, account_id: account, n, exp: Math.floor(Date.now() / 1000) + 900 }))}.s`;

/** Tokens the server takes; any other one is answered with 401. */
let good: string[];
let refreshed: string | 'refused' | 'down';
let root: Root;
const auth = { current: null as unknown as AuthContextValue };
function Harness() {
  const a = useAuth();
  useEffect(() => { auth.current = a; });
  return null;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const asked = () => vi.mocked(fetch).mock.calls.map(([url, o]) => `${url} ${(o?.headers as Record<string, string>)?.Authorization ?? ''}`);
const storedByAnotherTab = (access: string) => act(async () => {
  setTokens({ access, refresh: 'r' }, true);
  window.dispatchEvent(new StorageEvent('storage'));
});

beforeEach(async () => {
  localStorage.clear();
  good = [token('ana', 'a')];
  refreshed = 'refused';
  vi.stubGlobal('fetch', vi.fn(async (url: string, o?: RequestInit) => {
    if (url === '/auth/refresh') {
      if (refreshed === 'down') throw new TypeError('Failed to fetch');
      return refreshed === 'refused' ? json({}, 401) : json({ access_token: refreshed, refresh_token: 'r' });
    }
    const sent = (o?.headers as Record<string, string>).Authorization?.replace('Bearer ', '');
    if (!good.includes(sent)) return json({ detail: 'no' }, 401);
    const { sub } = JSON.parse(atob(sent.split('.')[1])) as { sub: string };
    return json(url === '/users/me' ? { id: sub, name: sub, email: '', created_at: '' } : []);
  }));
  setTokens({ access: good[0], refresh: 'r' }, true);
  root = createRoot(document.createElement('div'));
  await act(async () => { root.render(<AuthProvider><Harness /></AuthProvider>); });
  expect(auth.current.user?.id).toBe('ana');
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

describe('a tab whose stored sign-in another tab changed', () => {
  it('does not ask again as the other account, and goes along with it', async () => {
    const old = good[0];
    const other = token('ana', 'b');
    good = [other];
    refreshed = other;
    await act(async () => { await expect(api.machines.list(old)).rejects.toThrow('The account was changed in another tab'); });
    expect(asked()).not.toContain(`/machines Bearer ${other}`);
    expect(auth.current.activeAccountId).toBe('b');
  });

  it('shows another person under their own name', async () => {
    const other = token('dan', 'c');
    good = [other];
    await storedByAnotherTab(other);
    expect(auth.current.user?.id).toBe('dan');
    expect(auth.current.activeAccountId).toBe('c');
  });

  it('lets a running session end first', async () => {
    const other = token('ana', 'b');
    good.push(other);
    act(() => { auth.current.setSessionActive(true); });
    await storedByAnotherTab(other);
    expect(auth.current.activeAccountId).toBe('a');
    await act(async () => { auth.current.setSessionActive(false); });
    expect(auth.current.activeAccountId).toBe('b');
  });

  it('takes a newer token of its own account, also during a session', async () => {
    const newer = token('ana', 'a', 2);
    good = [newer];
    refreshed = newer;
    act(() => { auth.current.setSessionActive(true); });
    await act(async () => { await api.machines.list(token('ana', 'a')); });
    expect(auth.current.accessToken).toBe(newer);
  });
});

describe('a sign-in that cannot be renewed', () => {
  it('stays when the server is out of reach', async () => {
    good = [];
    refreshed = 'down';
    await act(async () => { await expect(api.machines.list(auth.current.accessToken!)).rejects.toThrow(); });
    expect(auth.current.user?.id).toBe('ana');
    expect(getTokens()).not.toBeNull();
  });

  it('ends when the server refuses', async () => {
    good = [];
    await act(async () => { await expect(api.machines.list(auth.current.accessToken!)).rejects.toThrow('Session expired'); });
    expect(auth.current.user).toBeNull();
  });
});
