export interface DesktopUser {
  id: string;
  email: string;
  name: string | null;
}

/** A non-ok HTTP answer. Carries the status so callers can tell a server that
 *  refused (401/403: the session is over) from one that merely failed, and
 *  both from a network error (a plain TypeError from fetch). */
export class AuthHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** True only when the server answered and said no. */
export function isRefused(e: unknown): boolean {
  return e instanceof AuthHttpError && (e.status === 401 || e.status === 403);
}

/** The account has two-factor authentication on. The server answers the
 *  password step with 200, empty tokens and `requires_2fa: true`; the desktop
 *  has no second step yet, so this is a sign-in it cannot complete. */
export class TwoFactorRequiredError extends Error {
  constructor() {
    super('two-factor authentication required');
  }
}

interface LoginResponse {
  access_token: string;
  refresh_token: string;
  requires_2fa?: boolean;
}

/** The desktop's server URL is not a build constant: it comes from the agent's
 *  config, which the user sets at deploy time. So the API surface is built per
 *  URL rather than imported as a module singleton. */
export function makeAuthApi(serverUrl: string) {
  const base = `${serverUrl.replace(/\/+$/, '')}/api`;

  async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new AuthHttpError(res.status, `${path} failed: ${res.status}`);
    return res.json() as Promise<T>;
  }

  return {
    async login(email: string, password: string): Promise<{ access_token: string; refresh_token: string }> {
      const res = await post<LoginResponse>('/auth/login', { email, password });
      // Checked before anyone stores anything: the tokens here are empty
      // strings, and treating them as a session ends in a misleading
      // "check your email and password".
      if (res.requires_2fa) throw new TwoFactorRequiredError();
      return res;
    },
    /** Ends the session on the server too, so its refresh token is worth
     *  nothing afterwards. Answers 204, with no body. */
    async logout(refreshToken: string): Promise<void> {
      const res = await fetch(`${base}/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (!res.ok) throw new AuthHttpError(res.status, `logout failed: ${res.status}`);
    },
    refresh: (refreshToken: string) =>
      post<{ access_token: string; refresh_token: string }>('/auth/refresh', { refresh_token: refreshToken }),
    /** Team access: a short-lived signed ticket proving this user may reach
     *  `peerId`, sent with the join. A 404 means no access in the active
     *  account, or a standalone peer no account governs. */
    async connectTicket(accessToken: string, peerId: string): Promise<{ ticket: string }> {
      const res = await fetch(`${base}/connect-tickets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ peer_id: peerId }),
      });
      if (!res.ok) throw new AuthHttpError(res.status, `connect-tickets failed: ${res.status}`);
      return res.json() as Promise<{ ticket: string }>;
    },
    async me(accessToken: string): Promise<DesktopUser> {
      const res = await fetch(`${base}/users/me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new AuthHttpError(res.status, `users/me failed: ${res.status}`);
      return res.json() as Promise<DesktopUser>;
    },
  };
}
