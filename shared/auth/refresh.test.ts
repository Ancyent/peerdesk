import { describe, it, expect, vi } from 'vitest';
import { createRefresher, type RefreshDeps } from './refresh';
import type { Tokens } from './tokenStore';

function deps(overrides: Partial<RefreshDeps> = {}) {
  let tokens: Tokens | null = { access: 'old-access', refresh: 'the-refresh' };
  return {
    getTokens: () => tokens,
    setTokens: vi.fn((t: Tokens) => { tokens = t; }),
    clearTokens: vi.fn(() => { tokens = null; }),
    post: vi.fn(async () => ({ access_token: 'new-access', refresh_token: 'the-refresh' })),
    ...overrides,
  };
}

describe('createRefresher', () => {
  it('stores the new pair on success', async () => {
    const d = deps();
    await createRefresher(d)();
    expect(d.post).toHaveBeenCalledWith('the-refresh');
    expect(d.setTokens).toHaveBeenCalledWith({ access: 'new-access', refresh: 'the-refresh' });
  });

  it('clears the tokens when the server rejects the refresh', async () => {
    const d = deps({ post: vi.fn(async () => { throw new Error('401'); }) });
    await expect(createRefresher(d)()).rejects.toThrow();
    expect(d.clearTokens).toHaveBeenCalled();
  });

  it('keeps the tokens when shouldClear says the failure is not final', async () => {
    const d = deps({
      post: vi.fn(async () => { throw new TypeError('Failed to fetch'); }),
      shouldClear: () => false,
    });
    await expect(createRefresher(d)()).rejects.toThrow('Failed to fetch');
    expect(d.clearTokens).not.toHaveBeenCalled();
    expect(d.getTokens()).toEqual({ access: 'old-access', refresh: 'the-refresh' });
  });

  it('does not call the server when there is nothing to refresh', async () => {
    const d = deps({ getTokens: () => null });
    await expect(createRefresher(d)()).rejects.toThrow();
    expect(d.post).not.toHaveBeenCalled();
  });

  it('collapses concurrent callers into one request', async () => {
    // Without single-flight, a screen that fires six requests on load and gets
    // six 401s issues six refreshes, five of which race to store a token the
    // sixth has already replaced.
    let resolve!: (v: { access_token: string; refresh_token: string }) => void;
    const post = vi.fn(() => new Promise<{ access_token: string; refresh_token: string }>(r => { resolve = r; }));
    const d = deps({ post });
    const refresher = createRefresher(d);
    const a = refresher();
    const b = refresher();
    resolve({ access_token: 'new-access', refresh_token: 'the-refresh' });
    await Promise.all([a, b]);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
