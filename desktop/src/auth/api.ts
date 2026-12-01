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
    login: (email: string, password: string) =>
      post<{ access_token: string; refresh_token: string }>('/auth/login', { email, password }),
    refresh: (refreshToken: string) =>
      post<{ access_token: string; refresh_token: string }>('/auth/refresh', { refresh_token: refreshToken }),
    async me(accessToken: string): Promise<DesktopUser> {
      const res = await fetch(`${base}/users/me`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new AuthHttpError(res.status, `users/me failed: ${res.status}`);
      return res.json() as Promise<DesktopUser>;
    },
  };
}
