import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getStorageKind } from '@pd/auth';
import { loadPlaceTree, makeRecents, useLatestVersion, type Place } from '@pd/machines';
import { api, type MachineOut } from '../api/client';
import { useAuth } from '../auth/useAuth';
import { DEFAULT_INACTIVE_AFTER_DAYS } from './lifecycle';
import { sortMachines, type Sorted } from './lists';

export const MACHINES_POLL_MS = 20_000;
/** A request left hanging by a sleeping laptop or a changed network must not
 *  hold the list up for good, nor keep it looking current. */
const LOOK_TIMEOUT_MS = 10_000;

function inTime<T>(answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('no answer')), LOOK_TIMEOUT_MS); });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

export interface MachinesValue {
  machines: MachineOut[];
  places: Place[];
  status: 'loading' | 'ready' | 'error';
  inactiveAfterDays: number;
  sorted: Sorted;
  /** The newest PeerDesk the server offers, once known. */
  latest: string | null;
  /** Look again now, places and the inactive limit included. */
  refresh: () => Promise<void>;
  /** What was just changed shows at once, not at the next look. */
  patch: (id: string, change: Partial<MachineOut>) => void;
  drop: (ids: string[]) => void;
  noteRecent: (peerId: string) => void;
}

const latestTag = async () => (await api.releases.latest()).tag_name;

export const MachinesContext = createContext<MachinesValue | null>(null);

export function useMachinesData(): MachinesValue {
  const v = useContext(MachinesContext);
  if (!v) throw new Error('useMachinesData used outside MachinesProvider');
  return v;
}

interface Props {
  userId: string;
  accountId: string | null;
  /** A session is open: nobody is looking at the list. */
  paused: boolean;
  children: ReactNode;
}

/** The account's machines for every page, looked up again while someone is
 *  looking. Give it a `key` of the person and the account: another one's
 *  machines must never show, not even for a moment.
 *
 *  A failed look keeps the last list and says so: an administrator whose
 *  network blinked should not see their machines vanish. */
export function MachinesProvider({ userId, accountId, paused, children }: Props) {
  const { accessToken } = useAuth();
  const tokenRef = useRef(accessToken);
  useEffect(() => { tokenRef.current = accessToken; });

  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [places, setPlaces] = useState<Place[]>([]);
  const [status, setStatus] = useState<MachinesValue['status']>('loading');
  const [inactiveAfterDays, setInactiveAfterDays] = useState(DEFAULT_INACTIVE_AFTER_DAYS);

  // Kept the way the sign-in is: for good, or for this tab only.
  const recentStore = useMemo(() => makeRecents(
    () => (getStorageKind() === 'local' ? localStorage : sessionStorage), `pd_recent_connections:${userId}:${accountId}`,
  ), [userId, accountId]);
  const [recents, setRecents] = useState(() => recentStore.get());

  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // Places already looked up: their names are asked for again only when a
  // machine points somewhere new.
  const known = useRef(new Set<string>());
  const limitKnown = useRef(false);

  // The list is useful without either, so their failure stays quiet: a place
  // without a name is left out, and the limit stays at its default, until the
  // next look.
  const loadPlaces = useCallback(async (pointedAt: string[] = []) => {
    const token = tokenRef.current;
    if (!token) return;
    try {
      const tree = await loadPlaceTree({
        companies: () => api.companies.list(token),
        locations: id => api.locations.list(token, id),
        groups: id => api.groups.list(token, id),
      });
      if (!live.current) return;
      pointedAt.forEach(id => known.current.add(id));
      setPlaces(tree);
    } catch { /* asked for again */ }
  }, []);
  const loadLimit = useCallback(async () => {
    const token = tokenRef.current;
    if (!token) return;
    try {
      const s = await api.accountSettings.get(token);
      if (!live.current) return;
      limitKnown.current = true;
      setInactiveAfterDays(s.inactive_after_days);
    } catch { /* the default stands */ }
  }, []);

  // One look at a time. An answer asked for before something was changed here
  // is already old, it would bring back a machine that was just removed, so
  // it is thrown away and asked for again.
  const changes = useRef(0);
  const running = useRef<Promise<void> | null>(null);
  const load = useCallback((): Promise<void> => {
    running.current ??= (async () => {
      try {
        for (;;) {
          const token = tokenRef.current;
          const asked = changes.current;
          if (!token || !live.current) return;
          const next = await inTime(api.machines.list(token));
          if (!live.current) return;
          if (asked !== changes.current) continue;
          setMachines(next);
          setStatus('ready');
          const unseen = next.flatMap(m => [m.company_id, m.location_id, m.group_id]).filter((id): id is string => !!id && !known.current.has(id));
          if (unseen.length > 0) void loadPlaces(unseen);
          return;
        }
      } catch {
        if (live.current) setStatus('error');
      } finally {
        running.current = null;
      }
    })();
    return running.current;
  }, [loadPlaces]);

  const refresh = useCallback(async () => { await Promise.all([load(), loadPlaces(), loadLimit()]); }, [load, loadPlaces, loadLimit]);

  useEffect(() => {
    if (paused) return;
    void refresh();
    const look = () => {
      if (document.visibilityState === 'hidden') return;
      void load();
      if (!limitKnown.current) void loadLimit();
    };
    const timer = setInterval(look, MACHINES_POLL_MS);
    document.addEventListener('visibilitychange', look);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', look); };
  }, [paused, load, loadLimit, refresh]);

  const patch = useCallback((id: string, change: Partial<MachineOut>) => {
    changes.current++;
    setMachines(list => list.map(m => (m.id === id ? { ...m, ...change } : m)));
  }, []);
  const drop = useCallback((ids: string[]) => {
    changes.current++;
    setMachines(list => list.filter(m => !ids.includes(m.id)));
  }, []);
  const noteRecent = useCallback((peerId: string) => setRecents(recentStore.add(peerId)), [recentStore]);

  const latest = useLatestVersion(latestTag);
  const sorted = useMemo(
    () => sortMachines({ machines, places, recents: recents.map(r => r.peerId), inactiveAfterDays }),
    [machines, places, recents, inactiveAfterDays],
  );
  const value = useMemo<MachinesValue>(
    () => ({ machines, places, status, inactiveAfterDays, sorted, latest, refresh, patch, drop, noteRecent }),
    [machines, places, status, inactiveAfterDays, sorted, latest, refresh, patch, drop, noteRecent],
  );
  return <MachinesContext.Provider value={value}>{children}</MachinesContext.Provider>;
}
