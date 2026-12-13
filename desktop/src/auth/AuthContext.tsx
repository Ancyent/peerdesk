import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  getTokens, setTokens, clear, createRefresher,
  tokenExpiringSoon, isIdleExpired, IDLE_THRESHOLD_MS, obtainConnectTicket,
} from '@pd/auth';
import { makeAuthApi, isRefused, type DesktopUser } from './api';

export interface AuthValue {
  user: DesktopUser | null;
  /** `code` comes from an authenticator app; empty when none was typed. */
  signIn(email: string, password: string, code?: string): Promise<void>;
  signOut(): void;
  accessToken: string | null;
  /** The access token to identify with right now, refreshed first if it is
   *  about to expire (after sleep or an Android resume, the keeper's timers
   *  were paused). Null when signed out or when the refresh fails or takes
   *  too long. Never rejects: a caller must always be able to go on
   *  anonymously. */
  ensureFreshToken(): Promise<string | null>;
  /** Team access: a connect ticket for `peerId`, minted for the user behind
   *  `accessToken` in its active account. Undefined whenever one cannot be had
   *  (no token, no access, standalone peer, server without tickets, network):
   *  never rejects, so a connect always goes on and signaling decides. */
  connectTicket(accessToken: string | null, peerId: string): Promise<string | undefined>;
}

/** Given directly only in a session window, which borrows the account of the
 *  main one (src/sessions). */
export const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth used outside AuthProvider');
  return v;
}

const KEEPER_TICK_MS = 60_000;
export const RESTORE_RETRY_MS = 15_000;
// How far ahead of actual expiry the keeper proactively refreshes the access
// token. Matches the web's call site so both apps refresh on the same margin.
const REFRESH_SKEW_MS = 2 * 60 * 1000;
// Upper bound on the refresh done just before identifying to signaling. The
// signaling nonce lives 60s; a refresh hanging on a dead network must not
// eat it, so past this the connection goes on anonymously.
const FRESH_TOKEN_TIMEOUT_MS = 10_000;

export function AuthProvider(
  { serverUrl, sessionActive, children }: { serverUrl: string; sessionActive: boolean; children: ReactNode },
) {
  const [user, setUser] = useState<DesktopUser | null>(null);
  const [token, setToken] = useState<string | null>(() => getTokens()?.access ?? null);
  const api = useMemo(() => makeAuthApi(serverUrl), [serverUrl]);
  const lastActivity = useRef<number>(Date.now());
  const userRef = useRef<DesktopUser | null>(null);
  userRef.current = user;
  // Bumped by every explicit sign-in and sign-out. The startup restore runs in
  // the background; if either happens while it is in flight, its answer is
  // about a session that no longer exists and must not be applied.
  const epoch = useRef(0);

  const endSession = useCallback((on: ReturnType<typeof makeAuthApi>) => {
    epoch.current++;
    // Best effort: signed out here either way, server or no server.
    const stored = getTokens();
    if (stored) on.logout(stored.refresh).catch(() => {});
    clear();
    setUser(null);
    setToken(null);
  }, []);
  const signOut = useCallback(() => endSession(api), [endSession, api]);

  // A session belongs to the server that gave it. Pointed at another one, end
  // it on the old server; its tokens must not be sent to the new one. Before
  // the restore below, which would do just that.
  const sessionServer = useRef('');
  useEffect(() => {
    const previous = sessionServer.current;
    if (!serverUrl || previous === serverUrl) return;
    sessionServer.current = serverUrl;
    if (previous) endSession(makeAuthApi(previous));
  }, [serverUrl, endSession]);
  // Until the effect above has run, and for an answer that comes after it, the
  // session at hand is not this server's. Children run their effects first.
  const sameServer = useCallback(() => sessionServer.current === serverUrl, [serverUrl]);

  const refresh = useMemo(() => {
    // The session the running refresh is for. Signed out (or in again) while
    // it was on its way, its answer must not bring the old session back.
    let startedIn = -1;
    const current = () => epoch.current === startedIn;
    return createRefresher({
      getTokens,
      setTokens: (t) => { if (current()) { setTokens(t, true); setToken(t.access); } },
      clearTokens: () => { if (current()) clear(); },
      // Only a refusal clears the stored pair. A launch or a long outage with
      // no network must not throw away a session that is still valid.
      shouldClear: isRefused,
      post: (rt) => { startedIn = epoch.current; return api.refresh(rt); },
    });
  }, [api]);

  const signIn = useCallback(async (email: string, password: string, code = '') => {
    const res = await api.login(email, password, code);
    if (!sameServer()) {
      api.logout(res.refresh_token).catch(() => {});
      throw new Error('signed in to a server no longer in use');
    }
    epoch.current++;
    // Signed in over another session: that one ends on the server too.
    const previous = getTokens();
    if (previous) api.logout(previous.refresh).catch(() => {});
    // No "remember me" on desktop: storage is always persistent, unlike the
    // web, which preserves a user choice this app does not offer.
    setTokens({ access: res.access_token, refresh: res.refresh_token }, true);
    setToken(res.access_token);
    lastActivity.current = Date.now();
    let me: DesktopUser;
    try {
      me = await api.me(res.access_token);
    } catch (e) {
      if (!sameServer()) throw e;
      // The tokens are already stored. Left there, the startup restore would
      // bring this failed sign-in back as a valid session on the next launch.
      clear();
      setToken(null);
      setUser(null);
      throw e;
    }
    if (!sameServer()) throw new Error('signed in to a server no longer in use');
    setUser(me);
  }, [api, sameServer]);

  const ensureFreshToken = useCallback(async (): Promise<string | null> => {
    if (!userRef.current || !sameServer()) return null;
    const tokens = getTokens();
    if (!tokens) return null;
    if (!tokenExpiringSoon(tokens.access, Date.now(), REFRESH_SKEW_MS)) return tokens.access;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        refresh(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('refresh timed out')), FRESH_TOKEN_TIMEOUT_MS);
        }),
      ]);
      return getTokens()?.access ?? null;
    } catch (e) {
      // A refused refresh means the session is over; anything else (offline,
      // slow server) just means this one connection goes anonymous.
      if (isRefused(e)) signOut();
      return null;
    } finally {
      clearTimeout(timer);
    }
  }, [refresh, signOut, sameServer]);

  // Restore a stored session at startup. Fire-and-forget: hosting never
  // waits on this, and nothing is shown while it runs. With no server URL yet
  // (the agent status has not loaded) there is no one to ask; the effect
  // runs again once the URL arrives.
  useEffect(() => {
    if (!serverUrl) return;
    const stored = getTokens();
    if (!stored) return;
    const startEpoch = epoch.current;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const stale = () => cancelled || epoch.current !== startEpoch;
    const restore = async () => {
      if (stale()) return;
      let me: DesktopUser;
      try {
        try {
          me = await api.me(stored.access);
        } catch (e) {
          // An expired access token is the normal case after a long time
          // closed: refresh once and ask again.
          if (!isRefused(e)) throw e;
          await refresh();
          const fresh = getTokens();
          if (!fresh) throw e;
          me = await api.me(fresh.access);
        }
      } catch (e) {
        if (stale()) return;
        // The server said no: the session is over. Anything else (offline,
        // server down) keeps the tokens and tries again: the machine list
        // should come back with the server, not at the next launch. Until
        // then the UI is signed out and a connect offers the sign-in.
        if (isRefused(e)) { clear(); setToken(null); }
        else retry = setTimeout(() => { void restore(); }, RESTORE_RETRY_MS);
        return;
      }
      if (stale()) return;
      lastActivity.current = Date.now();
      setToken(getTokens()?.access ?? null);
      setUser(me);
    };
    void restore();
    return () => { cancelled = true; clearTimeout(retry); };
  }, [api, serverUrl, refresh]);

  // A live remote session counts as activity. Without this, a support session
  // outlives the idle threshold while the user works inside the remote screen
  // and never touches this app's own window, and the sign-out reads as a crash.
  useEffect(() => { if (sessionActive) lastActivity.current = Date.now(); }, [sessionActive]);

  // Outside a session, ordinary use of the window counts. Without this, someone
  // signed in and clicking around the app for a day is signed out for being
  // idle, which is plainly wrong. Passive listeners so this never delays input.
  useEffect(() => {
    const mark = () => { lastActivity.current = Date.now(); };
    const events = ['mousedown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const e of events) window.addEventListener(e, mark, { passive: true });
    return () => { for (const e of events) window.removeEventListener(e, mark); };
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      // Nothing to keep alive for an anonymous UI: tokens left in storage by
      // a restore that could not reach the server are not a session yet.
      if (!userRef.current) return;
      const tokens = getTokens();
      if (!tokens) return;
      const now = Date.now();
      if (!sessionActive && isIdleExpired(lastActivity.current, now, IDLE_THRESHOLD_MS)) {
        signOut();
        return;
      }
      if (tokenExpiringSoon(tokens.access, now, REFRESH_SKEW_MS)) {
        // Only a refusal ends the session. With the server unreachable the next
        // tick tries again; signing out here would empty the machine list.
        refresh().catch(e => { if (isRefused(e)) signOut(); });
      }
    }, KEEPER_TICK_MS);
    return () => clearInterval(id);
  }, [refresh, signOut, sessionActive]);

  const connectTicket = useCallback(
    (accessToken: string | null, peerId: string) =>
      obtainConnectTicket(accessToken, peerId, (t, p) => api.connectTicket(t, p)),
    [api],
  );

  const value = useMemo<AuthValue>(
    () => ({ user, signIn, signOut, accessToken: token, ensureFreshToken, connectTicket }),
    [user, signIn, signOut, token, ensureFreshToken, connectTicket],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
