export interface DesktopUser {
  id: string;
  email: string;
  name: string | null;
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
    if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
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
      if (!res.ok) throw new Error(`users/me failed: ${res.status}`);
      return res.json() as Promise<DesktopUser>;
    },
  };
}
