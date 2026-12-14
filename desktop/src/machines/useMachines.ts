import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makeMachinesApi } from './api';
import { useLatestVersion, type ApiMachine, type Place, type Placement } from '@pd/machines';

export const MACHINES_POLL_MS = 20_000;
/** Places change rarely, and reading them all takes a request for each. */
export const PLACES_EVERY_MS = 5 * 60_000;

export type MachinesStatus = 'signedOut' | 'loading' | 'ready' | 'error';

interface Options {
  serverUrl: string | null;
  /** Identity of the signed-in user, null when signed out. A different user
   *  means a different list, so it must change when the account does. */
  userId: string | null;
  getToken: () => Promise<string | null>;
}

/** The signed-in account's machines, refreshed while the app runs.
 *
 *  A failed refresh keeps the last list and says 'error': an administrator
 *  whose network blinked should not see their machines vanish. Signing out or
 *  switching accounts drops the list at once. */
export function useMachines({ serverUrl, userId, getToken }: Options) {
  const [machines, setMachines] = useState<ApiMachine[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [status, setStatus] = useState<MachinesStatus>('signedOut');
  const [isAdmin, setIsAdmin] = useState(false);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const api = useMemo(() => (serverUrl ? makeMachinesApi(serverUrl) : null), [serverUrl]);
  const loadRef = useRef<() => void>(() => {});

  useEffect(() => {
    setMachines([]);
    setPlaces([]);
    setIsAdmin(false);
    if (!api || !userId) {
      setStatus('signedOut');
      loadRef.current = () => {};
      return;
    }
    setStatus('loading');
    let cancelled = false;
    let running = false;
    // Place IDs already looked up. A machine that points somewhere new has them
    // all read again at once, not when their time comes.
    const asked = new Set<string>();
    let placesDue = 0;
    let roleKnown = false;

    const load = async () => {
      if (running) return;
      running = true;
      try {
        const token = await getTokenRef.current();
        if (cancelled) return;
        if (!token) { setStatus('error'); return; }
        const next = await api.machines(token);
        if (cancelled) return;
        setMachines(next);
        setStatus('ready');
        // Not worth holding the list for, and the next poll tries again.
        if (!roleKnown) {
          api.role(token).then((role) => {
            if (cancelled) return;
            roleKnown = true;
            setIsAdmin(role === 'admin');
          }).catch(() => {});
        }
        const unseen = next.flatMap(m => [m.company_id, m.location_id, m.group_id])
          .filter((id): id is string => !!id && !asked.has(id));
        if (unseen.length === 0 && Date.now() < placesDue) return;
        // The list is useful without the places, so their failure stays
        // quiet and the next poll tries again.
        const names = await api.placeTree(token).catch(() => null);
        if (cancelled || !names) return;
        unseen.forEach(id => asked.add(id));
        placesDue = Date.now() + PLACES_EVERY_MS;
        setPlaces(names);
      } catch {
        if (!cancelled) setStatus('error');
      } finally {
        running = false;
      }
    };

    loadRef.current = () => { void load(); };
    void load();
    const timer = setInterval(() => { void load(); }, MACHINES_POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [api, userId]);

  const refresh = useCallback(() => loadRef.current(), []);

  const actions = useMemo(() => {
    const withToken = async <T>(run: (a: NonNullable<typeof api>, token: string) => Promise<T>): Promise<T> => {
      const token = api && await getTokenRef.current();
      if (!api || !token) throw new Error('signed out');
      return run(api, token);
    };
    // What was just changed shows at once, not at the next poll.
    const patch = (id: string, change: Partial<ApiMachine>) =>
      setMachines(list => list.map(m => (m.id === id ? { ...m, ...change } : m)));
    return {
      iceServers: () => withToken((a, token) => a.iceServers(token)),
      async savedPassword(id: string): Promise<string | null> {
        const password = await withToken((a, token) => a.savedPassword(token, id));
        if (password === null) patch(id, { has_saved_password: false });
        return password;
      },
      async savePassword(id: string, password: string): Promise<void> {
        await withToken((a, token) => a.savePassword(token, id, password));
        patch(id, { has_saved_password: true });
      },
      async forgetPassword(id: string): Promise<void> {
        await withToken((a, token) => a.forgetPassword(token, id));
        patch(id, { has_saved_password: false });
      },
      loadPlaces: () => withToken((a, token) => a.placeTree(token)),
      async rename(id: string, name: string): Promise<void> {
        const saved = await withToken((a, token) => a.rename(token, id, name));
        patch(id, { name: saved.name });
      },
      async place(id: string, to: Placement): Promise<void> {
        const { company_id, location_id, group_id, group_name } = await withToken((a, token) => a.place(token, id, to));
        patch(id, { company_id, location_id, group_id, group_name });
        // The place may be one nobody pointed at before: its name is needed.
        loadRef.current();
      },
      async setAutoUpdate(id: string, on: boolean): Promise<void> {
        await withToken((a, token) => a.setAutoUpdate(token, id, on));
        patch(id, { auto_update: on });
      },
    };
  }, [api]);

  const fetchTag = useMemo(() => (api && userId ? async () => {
    const token = await getTokenRef.current();
    if (!token) throw new Error('signed out');
    return api.latestTag(token);
  } : null), [api, userId]);
  const latest = useLatestVersion(fetchTag);

  return { machines, places, status, isAdmin, latest, refresh, ...actions };
}
