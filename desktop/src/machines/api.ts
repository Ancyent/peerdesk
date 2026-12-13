import { AuthHttpError } from '../auth/api';
import type { ApiMachine, Place } from './list';

/** A request left hanging by a sleeping laptop or a changed network must not
 *  hold the list up for good. */
export const REQUEST_TIMEOUT_MS = 10_000;

interface Company { id: string; name: string; }
interface Location { id: string; name: string; company_id: string; }

/** The account's machines and places. Same shape as `makeAuthApi`: built per
 *  server URL, which is a setting of this app and not a build constant. */
export function makeMachinesApi(serverUrl: string) {
  const base = `${serverUrl.replace(/\/+$/, '')}/api`;

  async function get<T>(path: string, accessToken: string): Promise<T> {
    // Not AbortSignal.timeout: older WebKitGTK lacks it.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(`${base}${path}`, {
        headers: { Authorization: `Bearer ${accessToken}` }, signal: abort.signal,
      });
      if (!res.ok) throw new AuthHttpError(res.status, `${path} failed: ${res.status}`);
      return await res.json() as T;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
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
