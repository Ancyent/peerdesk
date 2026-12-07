// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setTokens, clear } from '@pd/auth';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    api: {
      ...actual.api,
      auth: {
        ...actual.api.auth,
        listAccounts: vi.fn().mockResolvedValue([]),
        login: vi.fn().mockResolvedValue({ access_token: 'acc-2', refresh_token: 'ref-2', token_type: 'bearer' }),
      },
      users: { ...actual.api.users, me: vi.fn() },
    },
  };
});

import { api } from '../api/client';
import { AuthProvider } from './AuthContext';
import { useAuth } from './useAuth';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let ctx: ReturnType<typeof useAuth> | null = null;
const capture = (v: ReturnType<typeof useAuth>) => { ctx = v; };
function Probe() {
  const value = useAuth();
  useEffect(() => { capture(value); });
  return null;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<AuthProvider><Probe /></AuthProvider>); });
  await act(async () => { await Promise.resolve(); });
}

const me = (toolbar_position: string | null) =>
  ({ id: '1', email: 'a@b.com', name: 'A', created_at: '', language: null, toolbar_position });

beforeEach(() => {
  clear();
  ctx = null;
  vi.mocked(api.users.me).mockReset();
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  clear();
});

describe('toolbar position follows the user', () => {
  it('is loaded with the user on start-up, from the server', async () => {
    setTokens({ access: 'acc-1', refresh: 'ref-1' }, true);
    vi.mocked(api.users.me).mockResolvedValue(me('right'));
    await mount();
    expect(ctx!.user?.toolbar_position).toBe('right');
  });

  it('is loaded at sign-in, so a new browser gets the saved edge', async () => {
    await mount();
    expect(ctx!.user).toBeNull();
    vi.mocked(api.users.me).mockResolvedValue(me('bottom'));
    await act(async () => { await ctx!.login('a@b.com', 'pw'); });
    expect(ctx!.user?.toolbar_position).toBe('bottom');
  });

  it('updateUser changes it in place without refetching the user', async () => {
    setTokens({ access: 'acc-1', refresh: 'ref-1' }, true);
    vi.mocked(api.users.me).mockResolvedValue(me(null));
    await mount();
    const calls = vi.mocked(api.users.me).mock.calls.length;
    act(() => { ctx!.updateUser({ toolbar_position: 'top' }); });
    expect(ctx!.user?.toolbar_position).toBe('top');
    expect(ctx!.user?.email).toBe('a@b.com');
    expect(vi.mocked(api.users.me).mock.calls.length).toBe(calls);
  });

  it('updateUser is a no-op while signed out', async () => {
    await mount();
    act(() => { ctx!.updateUser({ toolbar_position: 'top' }); });
    expect(ctx!.user).toBeNull();
  });
});
