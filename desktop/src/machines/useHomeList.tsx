import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/AuthContext';
import type { NavEntry } from '../components/home/Sidebar';
import { useAgentContext } from '../context/AppContext';
import { useServerReachable } from '../hooks/useServerReachable';
import { addRecent, getRecents } from '../lib/recents';
import type { SessionStart } from '../types';
import { useMachineList } from './MachinesContext';
import { ListEmpty, buildRows, connectTarget, countFor, filterRows, type Scope } from '@pd/machines';

/** Everything a home screen shows, whatever it looks like: the machines of the
 *  account and those used lately, the lists they fall in, and the search. */
export function useHomeList(onConnect: (peerId: string, start?: SessionStart) => void) {
  const { t } = useTranslation('home');
  const { status } = useAgentContext();
  const { user } = useAuth();
  const { reachable, check } = useServerReachable(status.server_url);
  const { machines, places, status: listStatus, refresh } = useMachineList();
  const [recents, setRecents] = useState(() => getRecents());
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Scope | null>(null);

  const rows = useMemo(
    () => buildRows({ machines, places, recents: recents.map(r => r.peerId), ownPeerId: status.peer_id }),
    [machines, places, recents, status.peer_id],
  );

  // A phone can be pointed at another server, where those mean nothing.
  useEffect(() => { setRecents(getRecents()); }, [status.server_url]);

  const signedIn = user !== null;
  const down = reachable === false;
  const stale = down || listStatus === 'error';

  const placeEntries: NavEntry[] = signedIn
    ? places
        .map(p => ({ scope: `place:${p.id}` as Scope, label: p.name, count: countFor(rows, `place:${p.id}`), icon: 'folder' as const }))
        .filter(e => e.count > 0)
    : [];
  const scopes: NavEntry[] = [
    { scope: 'recent', label: t('home:list.recent'), count: countFor(rows, 'recent'), icon: 'clock' },
    ...(signedIn ? [
      { scope: 'online', label: t('home:list.online'), count: countFor(rows, 'online'), icon: 'online' },
      { scope: 'all', label: t('home:list.all'), count: countFor(rows, 'all'), icon: 'stack' },
    ] satisfies NavEntry[] : []),
  ];
  // A picked list can go away (signed out, the last machine of a place moved).
  const entries = [...scopes, ...placeEntries];
  const fallback: Scope = signedIn && countFor(rows, 'recent') === 0 ? 'all' : 'recent';
  const scope = picked && entries.some(e => e.scope === picked) ? picked : fallback;

  const searching = query.trim() !== '';
  const visible = filterRows(rows, scope, query);
  const target = connectTarget(rows, query, stale);

  const connect = (peerId: string, start?: SessionStart) => {
    setRecents(addRecent(peerId));
    // Coming back finds the list, not what was searched for.
    setQuery('');
    onConnect(peerId, start);
  };
  const empty = () => (
    <ListEmpty t={t} query={query} scope={scope} loading={listStatus === 'loading'} failed={signedIn && listStatus === 'error'} />
  );

  return {
    server: status.server_url, user, signedIn, reachable, down, stale,
    retry: () => { check(); refresh(); },
    rows, scopes, places: placeEntries, scope, pick: setPicked,
    query, setQuery, searching, visible, target, empty, connect,
    title: searching ? t('home:list.matches') : entries.find(e => e.scope === scope)!.label,
  };
}
