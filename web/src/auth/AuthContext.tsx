import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { api, ApiError, setOnAuthFailure, setOnRefreshed, refreshAccessToken } from '../api/client';
import type { UserOut, AccountMembershipOut } from '../api/client';
import { getTokens, setTokens as storeSetTokens, clear as clearStore, getStorageKind } from '@pd/auth';
import { isIdleExpired, IDLE_THRESHOLD_MS } from '@pd/auth';
import { tokenExpiringSoon, accountIdFromToken, userIdFromToken, sameIdentity } from '@pd/auth';
import { useActivityTracker } from '../hooks/useActivityTracker';
import i18n from '../i18n';
import { TwoFactorRequiredError, WrongCodeError } from './twoFactor';

// DB wins on load: once a user record with a supported, different language
// is available, it overrides the local/browser default P1 set via
// i18next-browser-languagedetector.
export function applyUserLanguage(user: { language?: string | null } | null) {
  const lng = user?.language;
  if (lng && (lng === 'en' || lng === 'ro') && i18n.language !== lng) {
    void i18n.changeLanguage(lng);
  }
}

interface AuthState {
  accessToken: string | null;
  user: UserOut | null;
  loading: boolean;
}

export interface AuthContextValue extends AuthState {
  accounts: AccountMembershipOut[];
  activeAccountId: string | null;
  role: string | null;
  /** `code` is the one from an authenticator app, for an account that wants it
   *  (see TwoFactorRequiredError). */
  login: (email: string, password: string, rememberMe?: boolean, code?: string) => Promise<void>;
  register: (email: string, name: string, password: string, rememberMe?: boolean) => Promise<void>;
  logout: () => void;
  setSessionActive: (active: boolean) => void;
  switchAccount: (accountId: string) => Promise<void>;
  // Persists a fresh token pair and loads the resulting user, the same way
  // login/register do. Shared with InvitePage, whose /auth/accept-invite
  // call also mints a token pair (for both the signed-out registration
  // branch and the signed-in "join with my existing account" branch).
  applyTokens: (access: string, refresh: string, rememberMe?: boolean) => Promise<void>;
  // Merges fields into the signed-in user held here, so a preference saved
  // from Settings (e.g. the viewer toolbar position) takes effect in this tab
  // without reloading /users/me. A no-op while signed out.
  updateUser: (patch: Partial<UserOut>) => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({
    accessToken: getTokens()?.access ?? null,
    user: null,
    loading: true,
  });
  const [accounts, setAccounts] = useState<AccountMembershipOut[]>([]);
  const lastActivity = useRef<number>(Date.now());
  const sessionActive = useRef<boolean>(false);
  const pendingLogout = useRef<boolean>(false);

  useEffect(() => {
    if (!state.accessToken) { setAccounts([]); return; }
    api.auth.listAccounts(state.accessToken)
      .then(setAccounts)
      .catch(() => setAccounts([]));
  }, [state.accessToken]);

  const activeAccountId = state.accessToken ? accountIdFromToken(state.accessToken) : null;
  const role = accounts.find(a => a.account_id === activeAccountId)?.role ?? null;

  const switchAccount = useCallback(async (accountId: string) => {
    const tokens = getTokens();
    if (!tokens) return;
    const { access_token } = await api.auth.switchAccount(tokens.access, accountId);
    // Keep storage in sync with context state (same pattern as login/register)
    // so a reload before the next token refresh doesn't revert to the old account.
    storeSetTokens({ access: access_token, refresh: tokens.refresh }, getStorageKind() === 'local');
    setState(s => ({ ...s, accessToken: access_token }));
  }, []);

  const doLogout = useCallback(() => {
    const refresh = getTokens()?.refresh;
    // Best-effort: we clear local storage and drop the session regardless,
    // so the user is logged out client-side either way. Failing to also
    // invalidate the refresh token server-side is not something they need
    // to act on.
    if (refresh) api.auth.logout(refresh).catch(() => {});
    clearStore();
    setState({ accessToken: null, user: null, loading: false });
  }, []);

  // Forced logout from the API layer (refresh failed). Defer while a viewer session is active.
  useEffect(() => {
    setOnAuthFailure(() => {
      if (sessionActive.current) { pendingLogout.current = true; return; }
      clearStore();
      setState({ accessToken: null, user: null, loading: false });
    });
  }, []);

  // What is stored is shared with the other tabs, and the account can also be
  // changed on another computer. This tab goes along, name and machines
  // together, but never under a running session: that one stays whose it is.
  const mine = useRef(state.accessToken);
  useEffect(() => { mine.current = state.accessToken; }, [state.accessToken]);
  const followStored = useCallback(() => {
    const stored = getTokens()?.access;
    const now = mine.current;
    if (!stored || !now || stored === now) return;
    if (!sameIdentity(now, stored)) {
      if (sessionActive.current) return;
      if (userIdFromToken(now) !== userIdFromToken(stored)) {
        api.users.me(stored).then(user => {
          const latest = getTokens()?.access;
          if (!latest || !sameIdentity(latest, stored)) return;
          applyUserLanguage(user);
          setState({ user, accessToken: latest, loading: false });
        }).catch(() => { /* the next look tries again */ });
        return;
      }
    }
    setState(s => ({ ...s, accessToken: stored }));
  }, []);
  useEffect(() => {
    setOnRefreshed(followStored);
    window.addEventListener('storage', followStored);
    return () => window.removeEventListener('storage', followStored);
  }, [followStored]);

  const setSessionActive = useCallback((active: boolean) => {
    sessionActive.current = active;
    if (active) lastActivity.current = Date.now();
    if (!active && pendingLogout.current) {
      pendingLogout.current = false;
      clearStore();
      setState({ accessToken: null, user: null, loading: false });
    } else if (!active) {
      followStored();
    }
  }, [followStored]);

  useActivityTracker(useCallback(() => { lastActivity.current = Date.now(); }, []));

  // On mount: validate stored token and load user.
  useEffect(() => {
    const tokens = getTokens();
    if (!tokens) { setState(s => ({ ...s, loading: false })); return; }
    api.users.me(tokens.access)
      .then(user => {
        applyUserLanguage(user);
        setState(s => ({ ...s, user, accessToken: getTokens()?.access ?? null, loading: false }));
      })
      .catch(() => { clearStore(); setState({ accessToken: null, user: null, loading: false }); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Session keeper + idle mirror: tick every 60s.
  useEffect(() => {
    if (!state.user) return;
    const id = setInterval(() => {
      const now = Date.now();
      const idle = isIdleExpired(lastActivity.current, now, IDLE_THRESHOLD_MS);
      if (idle && !sessionActive.current) { doLogout(); return; }
      // proactively refresh only when recently active AND the access token is near expiry
      const recentlyActive = now - lastActivity.current < IDLE_THRESHOLD_MS;
      if (recentlyActive && tokenExpiringSoon(getTokens()?.access, now, 2 * 60 * 1000)) {
        refreshAccessToken()
          .then(followStored)
          .catch(() => {}); // a real failure surfaces via the next API call's interceptor
      } else {
        followStored();
      }
    }, 60_000);
    return () => clearInterval(id);
  }, [state.user, doLogout, followStored]);

  const finishAuth = async (access: string) => {
    const user = await api.users.me(access);
    applyUserLanguage(user);
    setState(s => ({ ...s, user, accessToken: access }));
  };

  const applyTokens = useCallback(async (access: string, refresh: string, rememberMe = false) => {
    storeSetTokens({ access, refresh }, rememberMe);
    lastActivity.current = Date.now();
    await finishAuth(access);
  }, []);

  const login = useCallback(async (email: string, password: string, rememberMe = false, code = '') => {
    let tokens = await api.auth.login(email, password, rememberMe);
    // These tokens are empty strings, not a session. Both steps run each time,
    // so the short-lived token between them never has to outlive someone
    // looking for their phone.
    if (tokens.requires_2fa) {
      if (!code || !tokens.temp_token) throw new TwoFactorRequiredError();
      try {
        tokens = await api.auth.loginCode(tokens.temp_token, code, rememberMe);
      } catch (e) {
        throw e instanceof ApiError && e.status === 401 ? new WrongCodeError() : e;
      }
    }
    await applyTokens(tokens.access_token, tokens.refresh_token, rememberMe);
  }, [applyTokens]);

  const register = useCallback(async (email: string, name: string, password: string, rememberMe = false) => {
    const tokens = await api.auth.register(email, name, password, rememberMe);
    await applyTokens(tokens.access_token, tokens.refresh_token, rememberMe);
  }, [applyTokens]);

  const updateUser = useCallback((patch: Partial<UserOut>) => {
    setState(s => (s.user ? { ...s, user: { ...s.user, ...patch } } : s));
  }, []);

  return (
    <AuthContext.Provider value={{
      ...state, accounts, activeAccountId, role,
      login, register, logout: doLogout, setSessionActive, switchAccount, applyTokens, updateUser,
    }}>
      {children}
    </AuthContext.Provider>
  );
}
