import { accountIdFromToken } from '@pd/auth';
import { toIceServers, type TurnCredentials } from '@pd/viewer';
import { AuthHttpError } from '../auth/api';
import type { ApiMachine, Place } from '@pd/machines';

/** A request left hanging by a sleeping laptop or a changed network must not
 *  hold the list up for good. */
export const REQUEST_TIMEOUT_MS = 10_000;

interface Company { id: string; name: string; }
interface Location { id: string; name: string; company_id: string; }

/** The account's machines and places. Same shape as `makeAuthApi`: built per
 *  server URL, which is a setting of this app and not a build constant. */
export function makeMachinesApi(serverUrl: string) {
  const base = `${serverUrl.replace(/\/+$/, '')}/api`;

  async function request(path: string, accessToken: string, method = 'GET', body?: unknown): Promise<Response> {
    // Not AbortSignal.timeout: older WebKitGTK lacks it.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(`${base}${path}`, {
        method, signal: abort.signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!res.ok) throw new AuthHttpError(res.status, `${path} failed: ${res.status}`);
      // Read here, so the time limit covers the body too; 204 has none.
      return new Response(res.status === 204 ? null : await res.text(), { status: res.status });
    } finally {
      clearTimeout(timer);
    }
  }
  const get = async <T>(path: string, accessToken: string) => (await request(path, accessToken)).json() as Promise<T>;

  return {
    /** The caller's role in the account the token is for; null if unclear. */
    async role(accessToken: string): Promise<string | null> {
      const accounts = await get<Array<{ account_id: string; role: string }>>('/auth/accounts', accessToken);
      const active = accountIdFromToken(accessToken);
      return accounts.find(a => a.account_id === active)?.role ?? null;
    },

    /** The password this person saved for the machine, or null. It lives in
     *  their account on the server, encrypted, never on this computer. */
    async savedPassword(accessToken: string, machineId: string): Promise<string | null> {
      try {
        return (await get<{ password: string }>(`/machines/${machineId}/saved-password`, accessToken)).password;
      } catch (e) {
        if (e instanceof AuthHttpError && e.status === 404) return null;
        throw e;
      }
    },
    async savePassword(accessToken: string, machineId: string, password: string): Promise<void> {
      await request(`/machines/${machineId}/saved-password`, accessToken, 'PUT', { password });
    },
    async forgetPassword(accessToken: string, machineId: string): Promise<void> {
      await request(`/machines/${machineId}/saved-password`, accessToken, 'DELETE');
    },
    /** Admins only; the server refuses anyone else. */
    async setAutoUpdate(accessToken: string, machineId: string, on: boolean): Promise<void> {
      await request(`/machines/${machineId}/update-policy`, accessToken, 'PATCH', { auto_update: on });
    },

    /** STUN and relay servers. Without a relay, machines on different networks
     *  may connect and show nothing. */
    iceServers: async (accessToken: string) =>
      toIceServers(await get<TurnCredentials>('/turn/credentials', accessToken)),

    machines: (accessToken: string) => get<ApiMachine[]>('/machines', accessToken),

    /** Companies and their locations as one list. Two companies can each have
     *  a "Warehouse"; those get the company in front, or the menu would show
     *  the same word twice. */
    async places(accessToken: string): Promise<Place[]> {
      const companies = await get<Company[]>('/companies', accessToken);
      const locations = (await Promise.all(
        companies.map(c => get<Location[]>(`/companies/${c.id}/locations`, accessToken)),
      )).flat();
      const uses = new Map<string, number>();
      for (const l of locations) uses.set(l.name, (uses.get(l.name) ?? 0) + 1);
      const companyNames = new Map(companies.map(c => [c.id, c.name]));
      return [
        ...companies.map(({ id, name }) => ({ id, name })),
        ...locations.map(l => ({
          id: l.id,
          name: uses.get(l.name)! > 1 ? `${companyNames.get(l.company_id)}, ${l.name}` : l.name,
        })),
      ];
    },
  };
}
