import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  getTokens, setTokens, clear, createRefresher,
  tokenExpiringSoon, isIdleExpired, IDLE_THRESHOLD_MS,
} from '@pd/auth';
import { makeAuthApi, type DesktopUser } from './api';

interface AuthValue {
  user: DesktopUser | null;
  signIn(email: string, password: string): Promise<void>;
  signOut(): void;
  accessToken: string | null;
}

const Ctx = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth used outside AuthProvider');
  return v;
}

const KEEPER_TICK_MS = 60_000;
// How far ahead of actual expiry the keeper proactively refreshes the access
// token. Matches the web's call site so both apps refresh on the same margin.
const REFRESH_SKEW_MS = 2 * 60 * 1000;

export function AuthProvider(
  { serverUrl, sessionActive, children }: { serverUrl: string; sessionActive: boolean; children: ReactNode },
) {
  const [user, setUser] = useState<DesktopUser | null>(null);
  const [token, setToken] = useState<string | null>(() => getTokens()?.access ?? null);
  const api = useMemo(() => makeAuthApi(serverUrl), [serverUrl]);
  const lastActivity = useRef<number>(Date.now());

  const signOut = useCallback(() => { clear(); setUser(null); setToken(null); }, []);

  const refresh = useMemo(() => createRefresher({
    getTokens,
    setTokens: (t) => { setTokens(t, true); setToken(t.access); },
    clearTokens: clear,
    post: (rt) => api.refresh(rt),
  }), [api]);

  const signIn = useCallback(async (email: string, password: string) => {
    const res = await api.login(email, password);
    // No "remember me" on desktop: storage is always persistent, unlike the
    // web, which preserves a user choice this app does not offer.
    setTokens({ access: res.access_token, refresh: res.refresh_token }, true);
    setToken(res.access_token);
    lastActivity.current = Date.now();
    setUser(await api.me(res.access_token));
  }, [api]);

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
      const tokens = getTokens();
      if (!tokens) return;
      const now = Date.now();
      if (!sessionActive && isIdleExpired(lastActivity.current, now, IDLE_THRESHOLD_MS)) {
        signOut();
        return;
      }
      if (tokenExpiringSoon(tokens.access, now, REFRESH_SKEW_MS)) {
        refresh().catch(() => signOut());
      }
    }, KEEPER_TICK_MS);
    return () => clearInterval(id);
  }, [refresh, signOut, sessionActive]);

  const value = useMemo<AuthValue>(
    () => ({ user, signIn, signOut, accessToken: token }),
    [user, signIn, signOut, token],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
