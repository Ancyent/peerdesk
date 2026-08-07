// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AuthProvider, useAuth } from './AuthContext';

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => { localStorage.clear(); host = document.createElement('div'); document.body.appendChild(host); });
afterEach(() => { act(() => { root?.unmount(); }); host.remove(); vi.restoreAllMocks(); });

function Probe({ onReady }: { onReady: (a: ReturnType<typeof useAuth>) => void }) {
  const auth = useAuth();
  onReady(auth);
  return <div>{auth.user ? auth.user.email : 'anonymous'}</div>;
}

function mount(sessionActive = false) {
  let latest!: ReturnType<typeof useAuth>;
  act(() => {
    root = createRoot(host);
    root.render(
      <AuthProvider serverUrl="http://server.example" sessionActive={sessionActive}>
        <Probe onReady={a => { latest = a; }} />
      </AuthProvider>,
    );
  });
  return () => latest;
}

function stubHappyPath() {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) =>
    String(url).endsWith('/auth/login')
      ? ({ ok: true, json: async () => ({ access_token: 'a', refresh_token: 'r' }) } as Response)
      : ({ ok: true, json: async () => ({ id: '1', email: 'ana@example.com', name: 'Ana' }) } as Response)));
}

// A three-segment JWT shaped exactly the way shared/auth/jwt.ts parses it:
// only the middle (payload) segment needs real content, base64url-encoded
// JSON with a numeric `exp` in seconds since epoch. A one-part string like
// 'a' fails `parts.length !== 3` and is unconditionally treated as
// "expiring soon" -- fine for tests that never let the keeper tick, but it
// would silently mask the keeper's real refresh-vs-skip decision in any
// test that does.
function makeToken(expiresInSeconds: number): string {
  const payload = { exp: Math.floor(Date.now() / 1000) + expiresInSeconds };
  const base64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `h.${base64url(JSON.stringify(payload))}.s`;
}

// Routes the three endpoints AuthProvider actually calls, unlike
// stubHappyPath (which answers every non-login request with a user object,
// including refresh calls -- harmless for tests that never trigger a
// refresh, but wrong once the keeper is exercised). The login response
// carries the caller's chosen access token so its expiry can be placed
// precisely; refresh responses mint a fresh long-lived token, mirroring a
// real server always issuing tokens with a full new life.
function stubRoutedFetch(loginAccessToken: string) {
  const fetchMock = vi.fn(async (url: unknown) => {
    const u = String(url);
    if (u.endsWith('/auth/login')) {
      return { ok: true, json: async () => ({ access_token: loginAccessToken, refresh_token: 'r' }) } as Response;
    }
    if (u.endsWith('/auth/refresh')) {
      return { ok: true, json: async () => ({ access_token: makeToken(15 * 60), refresh_token: 'r' }) } as Response;
    }
    return { ok: true, json: async () => ({ id: '1', email: 'ana@example.com', name: 'Ana' }) } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function refreshCallCount(fetchMock: ReturnType<typeof vi.fn>): number {
  return fetchMock.mock.calls.filter(call => String(call[0]).endsWith('/auth/refresh')).length;
}

// Mirrors AuthContext's internal keeper tick; not exported, so restated here.
const KEEPER_TICK_MS = 60_000;

describe('desktop AuthContext', () => {
  it('starts anonymous', () => {
    mount();
    expect(host.textContent).toBe('anonymous');
  });

  it('stores tokens and exposes the user after a successful sign-in', async () => {
    stubHappyPath();
    const auth = mount();
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    expect(host.textContent).toBe('ana@example.com');
    expect(auth().accessToken).toBe('a');
  });

  it('clears everything on sign-out', async () => {
    stubHappyPath();
    const auth = mount();
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    act(() => { auth().signOut(); });
    expect(host.textContent).toBe('anonymous');
    expect(auth().accessToken).toBeNull();
  });

  it('rejects a bad sign-in and stays anonymous', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) } as Response)));
    const auth = mount();
    await act(async () => { await expect(auth().signIn('ana@example.com', 'wrong')).rejects.toThrow(); });
    expect(host.textContent).toBe('anonymous');
  });

  it('keeps the session while a remote session is live, however idle the window is', async () => {
    // The assertion that stops a support session dying at the 24-hour mark for
    // a user who was working the whole time — inside the remote screen, where
    // this app sees no events at all.
    vi.useFakeTimers();
    stubRoutedFetch(makeToken(15 * 60)); // a realistic 15-minute access token, not the bare string 'a'
    const auth = mount(true); // sessionActive
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    await act(async () => { vi.advanceTimersByTime(25 * 60 * 60 * 1000); });
    expect(host.textContent).toBe('ana@example.com');
    vi.useRealTimers();
  });

  it('signs out after the idle threshold with no session and no interaction', async () => {
    vi.useFakeTimers();
    stubRoutedFetch(makeToken(15 * 60)); // a realistic 15-minute access token, not the bare string 'a'
    const auth = mount(false);
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    await act(async () => { vi.advanceTimersByTime(25 * 60 * 60 * 1000); });
    expect(host.textContent).toBe('anonymous');
    vi.useRealTimers();
  });

  // This pair is what actually proves the keeper checks expiry rather than
  // refreshing on every tick. Rendered text can't tell the difference -- both
  // an honest keeper and a keeper that refreshes unconditionally leave the
  // user signed in either way. The discriminator is the number of calls to
  // the refresh endpoint, counted directly off the fetch stub, because a
  // keeper that refreshes on every 60-second tick is a request storm against
  // the user's own server even though every test above would still pass.
  it('does not refresh a token with plenty of life left', async () => {
    vi.useFakeTimers();
    const fetchMock = stubRoutedFetch(makeToken(60 * 60)); // 1 hour, well outside the 2-minute skew
    const auth = mount(false);
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    await act(async () => { vi.advanceTimersByTime(10 * KEEPER_TICK_MS); }); // several keeper ticks
    expect(refreshCallCount(fetchMock)).toBe(0);
    vi.useRealTimers();
  });

  it('refreshes exactly once when the token enters the skew window', async () => {
    vi.useFakeTimers();
    const fetchMock = stubRoutedFetch(makeToken(60)); // 60s left, inside the 2-minute skew
    const auth = mount(false);
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    await act(async () => { vi.advanceTimersByTime(KEEPER_TICK_MS); }); // one keeper tick
    expect(refreshCallCount(fetchMock)).toBe(1);
    vi.useRealTimers();
  });
});
