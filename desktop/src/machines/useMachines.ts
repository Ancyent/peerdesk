import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makeMachinesApi } from './api';
import type { ApiMachine, Place } from './list';

export const MACHINES_POLL_MS = 20_000;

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
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const api = useMemo(() => (serverUrl ? makeMachinesApi(serverUrl) : null), [serverUrl]);
  const loadRef = useRef<() => void>(() => {});

  useEffect(() => {
    setMachines([]);
    setPlaces([]);
    if (!api || !userId) {
      setStatus('signedOut');
      loadRef.current = () => {};
      return;
    }
    setStatus('loading');
    let cancelled = false;
    let running = false;
    // Place IDs already looked up. Names are fetched again only when a machine
    // points somewhere new, not on every poll.
    const asked = new Set<string>();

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
        const unseen = next.flatMap(m => [m.location_id, m.company_id])
          .filter((id): id is string => !!id && !asked.has(id));
        if (unseen.length === 0) return;
        // The list is useful without place names, so their failure stays
        // quiet and the next poll tries again.
        const names = await api.places(token).catch(() => null);
        if (cancelled || !names) return;
        unseen.forEach(id => asked.add(id));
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
  return { machines, places, status, refresh };
}
