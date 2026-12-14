// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getTokens, setTokens } from '@pd/auth';
import { AuthProvider, RESTORE_RETRY_MS, useAuth } from './AuthContext';
import { TwoFactorRequiredError, WrongCodeError } from './api';

function seedTokens(access: string, refresh: string) { setTokens({ access, refresh }, true); }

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

  it('stays signed in when the refresh cannot reach the server, and signs out when it is refused', async () => {
    vi.useFakeTimers();
    const fetchMock = stubRoutedFetch(makeToken(60));
    const auth = mount(false);
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2 * KEEPER_TICK_MS); });
    expect(host.textContent).toBe('ana@example.com');
    fetchMock.mockImplementation(async () => ({ ok: false, status: 401, json: async () => ({}) } as Response));
    await act(async () => { await vi.advanceTimersByTimeAsync(KEEPER_TICK_MS); });
    expect(host.textContent).toBe('anonymous');
    vi.useRealTimers();
  });

  describe('ending a session', () => {
    const urls = (f: ReturnType<typeof vi.fn>, end: string) => f.mock.calls.filter(c => String(c[0]).endsWith(end));

    it('revokes the refresh token on the server when signing out', async () => {
      const fetchMock = stubRoutedFetch(makeToken(15 * 60));
      const auth = mount(false);
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      act(() => auth().signOut());
      const [call] = urls(fetchMock, '/auth/logout') as unknown as [string, RequestInit][];
      expect(JSON.parse(String(call[1].body))).toEqual({ refresh_token: 'r' });
      expect(getTokens()).toBeNull();
    });

    it('ends the first session when someone else signs in over it, also when that goes wrong', async () => {
      const fetchMock = stubRoutedFetch(makeToken(15 * 60));
      const auth = mount(false);
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      expect(urls(fetchMock, '/auth/logout')).toHaveLength(0);
      fetchMock.mockImplementation(async (url: unknown) => (String(url).endsWith('/auth/login')
        ? { ok: true, json: async () => ({ access_token: 'b', refresh_token: 'r2' }) }
        : { ok: false, status: 500, json: async () => ({}) }) as Response);
      await act(async () => { await auth().signIn('bob@example.com', 'pw').catch(() => {}); });
      const [call] = urls(fetchMock, '/auth/logout') as unknown as [string, RequestInit][];
      expect(JSON.parse(String(call[1].body))).toEqual({ refresh_token: 'r' });
      expect(host.textContent).toBe('anonymous');
      expect(getTokens()).toBeNull();
    });

    it('does not bring the session back when a refresh answers after sign-out', async () => {
      const fetchMock = stubRoutedFetch(makeToken(30)); // due for a refresh
      const auth = mount(false);
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      let answer!: (r: Response) => void;
      fetchMock.mockImplementation((url: unknown) => String(url).endsWith('/auth/refresh')
        ? new Promise<Response>(r => { answer = r; })
        : Promise.resolve({ ok: true } as Response));
      let fresh!: Promise<string | null>;
      act(() => { fresh = auth().ensureFreshToken(); });
      act(() => auth().signOut());
      await act(async () => {
        answer({ ok: true, json: async () => ({ access_token: 'late', refresh_token: 'late' }) } as Response);
        expect(await fresh).toBeNull();
      });
      expect(getTokens()).toBeNull();
      expect(auth().accessToken).toBeNull();
    });

    it('signs out, on the old server only, when the app is pointed at another one', async () => {
      const fetchMock = stubRoutedFetch(makeToken(15 * 60));
      const auth = mount(false);
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      await act(async () => {
        root!.render(<AuthProvider serverUrl="http://other.example" sessionActive={false}><Probe onReady={() => {}} /></AuthProvider>);
      });
      expect(host.textContent).toBe('anonymous');
      expect(getTokens()).toBeNull();
      expect(fetchMock.mock.calls.map(c => String(c[0])).filter(u => u.startsWith('http://other.example'))).toEqual([]);
      expect(String(urls(fetchMock, '/auth/logout')[0][0])).toBe('http://server.example/api/auth/logout');
    });

    it('hands out no token of the old server once pointed at another one, not even at first', async () => {
      stubRoutedFetch(makeToken(15 * 60));
      const auth = mount(false);
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      // Asks from an effect, as the machine list does: before the provider's own.
      const got: Array<Promise<string | null>> = [];
      const Asks = () => {
        const { ensureFreshToken } = useAuth();
        useEffect(() => { got.push(ensureFreshToken()); }, [ensureFreshToken]);
        return null;
      };
      await act(async () => {
        root!.render(<AuthProvider serverUrl="http://other.example" sessionActive={false}><Asks /></AuthProvider>);
      });
      expect(got.length).toBeGreaterThan(0);
      expect(await Promise.all(got)).toEqual(got.map(() => null));
    });
  });

  describe('restoring a stored session at startup', () => {
    const user = { id: '1', email: 'ana@example.com', name: 'Ana' };
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body } as Response);
    const no = (status: number) => ({ ok: false, status, json: async () => ({}) } as Response);

    it('signs the user back in when the stored token is still good', async () => {
      seedTokens('stored-access', 'stored-refresh');
      const fetchMock = vi.fn(async () => ok(user));
      vi.stubGlobal('fetch', fetchMock);
      const auth = mount();
      await vi.waitFor(() => expect(host.textContent).toBe('ana@example.com'));
      expect(auth().accessToken).toBe('stored-access');
      expect(fetchMock).toHaveBeenCalledWith('http://server.example/api/users/me',
        { headers: { Authorization: 'Bearer stored-access' } });
    });

    it('refreshes once and retries when the stored access token has expired', async () => {
      seedTokens('expired-access', 'stored-refresh');
      vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith('/auth/refresh')) return ok({ access_token: 'fresh-access', refresh_token: 'fresh-refresh' });
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
        return auth === 'Bearer fresh-access' ? ok(user) : no(401);
      }));
      const auth = mount();
      await vi.waitFor(() => expect(host.textContent).toBe('ana@example.com'));
      expect(auth().accessToken).toBe('fresh-access');
      expect(getTokens()).toEqual({ access: 'fresh-access', refresh: 'fresh-refresh' });
    });

    it('clears the stored tokens when the server refuses the session', async () => {
      seedTokens('dead-access', 'dead-refresh');
      const fetchMock = vi.fn(async () => no(401));
      vi.stubGlobal('fetch', fetchMock);
      const auth = mount();
      await vi.waitFor(() => expect(getTokens()).toBeNull());
      expect(host.textContent).toBe('anonymous');
      expect(auth().accessToken).toBeNull();
      // me, refresh: and no second me once the refresh was refused
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('clears the stored tokens when the account is refused even after a good refresh', async () => {
      // e.g. a deactivated account: the refresh endpoint still answers, but
      // /users/me says no with the fresh token too.
      seedTokens('stored-access', 'stored-refresh');
      vi.stubGlobal('fetch', vi.fn(async (url: unknown) =>
        String(url).endsWith('/auth/refresh')
          ? ok({ access_token: 'fresh-access', refresh_token: 'fresh-refresh' })
          : no(403)));
      mount();
      await vi.waitFor(() => expect(getTokens()).toBeNull());
      expect(host.textContent).toBe('anonymous');
    });

    it('keeps the stored tokens on a network error and stays signed out', async () => {
      seedTokens('stored-access', 'stored-refresh');
      const fetchMock = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
      vi.stubGlobal('fetch', fetchMock);
      mount();
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await act(async () => { await new Promise(r => setTimeout(r, 0)); });
      expect(host.textContent).toBe('anonymous');
      expect(getTokens()).toEqual({ access: 'stored-access', refresh: 'stored-refresh' });
    });

    it('does not run the keeper while nobody is signed in', async () => {
      // Tokens the restore could not validate (offline launch) are not a
      // session; refreshing them every minute for an anonymous UI is wasted
      // traffic and keeps a dead pair looking alive.
      vi.useFakeTimers();
      seedTokens(makeToken(30), 'stored-refresh'); // inside the skew window
      const fetchMock = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
      vi.stubGlobal('fetch', fetchMock);
      mount();
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(5 * KEEPER_TICK_MS); });
      expect(refreshCallCount(fetchMock)).toBe(0);
      vi.useRealTimers();
    });

    it('signs the user back in once the server answers again, without a restart', async () => {
      vi.useFakeTimers();
      seedTokens(makeToken(15 * 60), 'stored-refresh');
      let up = false;
      vi.stubGlobal('fetch', vi.fn(async () => {
        if (!up) throw new TypeError('Failed to fetch');
        return ok(user);
      }));
      mount();
      await act(async () => { await vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS); });
      expect(host.textContent).toBe('anonymous');
      up = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(RESTORE_RETRY_MS); });
      expect(host.textContent).toBe('ana@example.com');
      vi.useRealTimers();
    });
  });

  it('leaves nothing stored when sign-in fails after the tokens arrived', async () => {
    // The login succeeded but /users/me did not. Left in storage, the tokens
    // would come back as a valid session at the next launch's restore.
    vi.stubGlobal('fetch', vi.fn(async (url: unknown) =>
      String(url).endsWith('/auth/login')
        ? ({ ok: true, status: 200, json: async () => ({ access_token: 'a', refresh_token: 'r' }) } as Response)
        : ({ ok: false, status: 500, json: async () => ({}) } as Response)));
    const auth = mount();
    await act(async () => { await expect(auth().signIn('ana@example.com', 'pw')).rejects.toThrow(); });
    expect(getTokens()).toBeNull();
    expect(localStorage.length).toBe(0);
    expect(auth().accessToken).toBeNull();
    expect(host.textContent).toBe('anonymous');
  });

  describe('connectTicket (team access, sent with auth_response)', () => {
    it('asks the configured server for a ticket for that peer, as that user', async () => {
      const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ticket: 'v1.p.s' }) } as Response));
      vi.stubGlobal('fetch', fetchMock);
      const auth = mount();
      let got: string | undefined;
      await act(async () => { got = await auth().connectTicket('the-token', '123456789'); });
      expect(got).toBe('v1.p.s');
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('http://server.example/api/connect-tickets');
      expect(init.method).toBe('POST');
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer the-token');
      expect(JSON.parse(String(init.body))).toEqual({ peer_id: '123456789' });
    });

    it('resolves to undefined, without rejecting, when the server says no', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) } as Response)));
      const auth = mount();
      let got: string | undefined = 'unset';
      await act(async () => { got = await auth().connectTicket('the-token', '123456789'); });
      expect(got).toBeUndefined();
    });

    it('does not call the server without a token', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const auth = mount();
      expect(await auth().connectTicket(null, '123456789')).toBeUndefined();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('ensureFreshToken (used right before identifying to signaling)', () => {
    it('refreshes a token about to expire and returns the fresh one', async () => {
      const fetchMock = stubRoutedFetch(makeToken(30)); // inside the 2-minute skew
      const auth = mount();
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      let got: string | null = null;
      await act(async () => { got = await auth().ensureFreshToken(); });
      expect(refreshCallCount(fetchMock)).toBe(1);
      expect(got).toBe(getTokens()!.access);
      expect(got).not.toBe(null);
    });

    it('returns the current token without a refresh when it has life left', async () => {
      const token = makeToken(60 * 60);
      const fetchMock = stubRoutedFetch(token);
      const auth = mount();
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      let got: string | null = null;
      await act(async () => { got = await auth().ensureFreshToken(); });
      expect(got).toBe(token);
      expect(refreshCallCount(fetchMock)).toBe(0);
    });

    it('returns null, without rejecting, when the refresh fails', async () => {
      const fetchMock = stubRoutedFetch(makeToken(30));
      const auth = mount();
      await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
      fetchMock.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
      let got: string | null = 'unset';
      await act(async () => { got = await auth().ensureFreshToken(); });
      expect(got).toBeNull();
    });

    it('returns null when nobody is signed in', async () => {
      seedTokens(makeToken(60 * 60), 'r'); // stored, but never validated
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
      const auth = mount();
      expect(await auth().ensureFreshToken()).toBeNull();
    });
  });

  it('stores nothing and reports two-factor for a 2FA account', async () => {
    // The server's 2FA answer is a 200 with empty tokens; storing them and
    // asking /users/me with '' is what used to turn this into "wrong password".
    const fetchMock = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ access_token: '', refresh_token: '', requires_2fa: true, temp_token: 't' }),
    } as Response));
    vi.stubGlobal('fetch', fetchMock);
    const auth = mount();
    await act(async () => {
      await expect(auth().signIn('ana@example.com', 'pw')).rejects.toBeInstanceOf(TwoFactorRequiredError);
    });
    expect(localStorage.length).toBe(0);
    expect(auth().accessToken).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1); // no /users/me with an empty token
  });

  it('signs in with the code from an authenticator app, and tells a wrong one from a wrong password', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body } as Response);
      if (u.endsWith('/auth/login')) return answer(200, { access_token: '', refresh_token: '', requires_2fa: true, temp_token: 'temp' });
      if (u.endsWith('/auth/login/2fa')) {
        bodies.push(JSON.parse(String(init?.body)));
        return bodies[bodies.length - 1].code === '123456' ? answer(200, { access_token: 'a', refresh_token: 'r' }) : answer(401, {});
      }
      return answer(200, { id: '1', email: 'ana@example.com', name: 'Ana' });
    }));
    const auth = mount();
    await act(async () => {
      await expect(auth().signIn('ana@example.com', 'pw', '000000')).rejects.toBeInstanceOf(WrongCodeError);
    });
    expect(auth().accessToken).toBeNull();
    await act(async () => { await auth().signIn('ana@example.com', 'pw', '123456'); });
    expect(bodies[bodies.length - 1]).toEqual({ temp_token: 'temp', code: '123456' });
    expect(auth().user?.email).toBe('ana@example.com');
  });
});
