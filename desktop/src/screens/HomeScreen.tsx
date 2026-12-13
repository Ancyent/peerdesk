import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { useAgentContext } from '../context/AppContext';
import { useAuth } from '../auth/AuthContext';
import { useServerReachable } from '../hooks/useServerReachable';
import { useMachineList } from '../machines/MachinesContext';
import { buildRows, connectTarget, countFor, filterRows, missingDigits, type Scope } from '../machines/list';
import { getRecents, addRecent } from '../lib/recents';
import { HostAccessPage } from '../host/HostAccessPage';
import type { Visitor } from '../host/visitor';
import { canHost } from '../lib/platform';
import type { SettingsPage } from './SettingsScreen';
import { ConnectBar } from '../components/home/ConnectBar';
import { Icon } from '../components/home/Icon';
import { MachineDetails } from '../components/home/MachineDetails';
import { MachineTable } from '../components/home/MachineTable';
import { Sidebar, type NavEntry } from '../components/home/Sidebar';
import { ThisMachinePanel } from '../components/home/ThisMachinePanel';
import { useHomeStyles } from '../components/home/homeStyles';

interface Props {
  /** Who is connected to this machine now. */
  visitor?: Visitor | null;
  onConnect: (peerId: string) => void;
  onSignIn: () => void;
  onSettings: (page: SettingsPage) => void;
}

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div style={{ padding: '24px 18px', textAlign: 'center', borderRadius: 'var(--radius)', background: 'var(--bg-hover)' }}>
      <p style={{ fontWeight: 600, color: 'var(--text-1)' }}>{title}</p>
      {children && <div style={{ color: 'var(--text-2)' }}>{children}</div>}
    </div>
  );
}

/** The main window: this machine on the left, the machines to connect to on
 *  the right. Works signed out (by ID only); an account adds the list. */
export function HomeScreen({ visitor = null, onConnect, onSignIn, onSettings }: Props) {
  useHomeStyles();
  const { t } = useTranslation('home');
  const { status } = useAgentContext();
  const { user } = useAuth();
  const { reachable, check } = useServerReachable(status.server_url);
  const { machines, places, status: listStatus, refresh } = useMachineList();
  const [recents, setRecents] = useState(() => getRecents());
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Scope | null>(null);
  const [hostOpen, setHostOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const rows = useMemo(
    () => buildRows({ machines, places, recents: recents.map(r => r.peerId), ownPeerId: status.peer_id }),
    [machines, places, recents, status.peer_id],
  );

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
  const selected = hostOpen ? null : rows.find(r => r.peerId === selectedId && r.name !== null) ?? null;

  const connect = (peerId: string) => {
    setRecents(addRecent(peerId));
    // Coming back finds the list, not what was searched for.
    setQuery('');
    onConnect(peerId);
  };
  const closeDetails = () => {
    const id = selectedId;
    setSelectedId(null);
    document.querySelector<HTMLElement>(`[data-pd-row-name][data-peer="${id}"]`)?.focus();
  };

  const empty = () => {
    if (searching) {
      const missing = missingDigits(query);
      if (missing === 0) return <Notice title={t('home:empty.unknownId')}>{t('home:empty.unknownIdNote')}</Notice>;
      if (missing) return <Notice title={t('home:empty.partialId')}>{t('home:empty.partialIdNote')}</Notice>;
      return <Notice title={t('home:empty.noMatch')}>{t('home:empty.noMatchNote')}</Notice>;
    }
    if (listStatus === 'loading') return <Notice title={t('home:empty.loading')} />;
    if (signedIn && listStatus === 'error') return <Notice title={t('home:empty.failed')}>{t('home:empty.failedNote')}</Notice>;
    if (scope === 'online') return <Notice title={t('home:empty.noneOnline')} />;
    if (scope === 'recent') return <Notice title={t('home:empty.noRecent')}>{t('home:empty.noRecentNote')}</Notice>;
    return <Notice title={t('home:empty.noMachines')}>{t('home:empty.noMachinesNote')}</Notice>;
  };

  return (
    <div data-pd-home data-details={selected ? '' : undefined}>
      <Sidebar
        panel={canHost ? <ThisMachinePanel serverReachable={reachable} visitor={visitor} open={hostOpen} onDetails={() => setHostOpen(true)} /> : null}
        scopes={scopes}
        places={placeEntries}
        current={searching || hostOpen ? null : scope}
        onPick={s => { setPicked(s); setQuery(''); setHostOpen(false); }}
        userLabel={user ? user.name || user.email : null}
        onSignIn={status.server_url ? onSignIn : undefined}
        onSettings={() => onSettings('general')}
      />

      <main data-pd-home-main>
        {hostOpen && <div data-pd-home-body><HostAccessPage visitor={visitor} onSetUp={() => onSettings('access')} /></div>}
        <div data-pd-home-body hidden={hostOpen}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h1 style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.01em', color: 'var(--text-1)' }}>{t('home:connect.title')}</h1>
            <ConnectBar query={query} onQuery={setQuery} target={target} matches={visible.length} signedIn={signedIn} onConnect={connect} />
          </div>

          {down && (
            <div role="status" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '12px 16px', borderRadius: 'var(--radius)', background: 'var(--red-bg)' }}>
              <span style={{ display: 'flex', color: 'var(--red)' }}><Icon name="alert" size={20} /></span>
              <span style={{ flex: '1 1 260px' }}>
                <span style={{ display: 'block', fontWeight: 600, color: 'var(--text-1)' }}>{t('home:down.title')}</span>
                <span style={{ color: 'var(--text-2)' }}>{t('home:down.note')}</span>
              </span>
              <Button variant="secondary" onClick={() => { check(); refresh(); }} style={{ padding: '8px 13px', fontSize: 13 }}>{t('home:down.retry')}</Button>
            </div>
          )}

          <section>
            <h2 style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 6 }}>
              {searching ? t('home:list.matches') : entries.find(e => e.scope === scope)!.label}
            </h2>
            {visible.length > 0
              ? <MachineTable rows={visible} stale={stale} selectedId={selected?.peerId ?? null} onSelect={setSelectedId} onConnect={connect} />
              : empty()}
          </section>

          {!signedIn && status.server_url && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 14, padding: '16px 18px', borderRadius: 'var(--radius)', background: 'var(--bg-hover)' }}>
              <span style={{ flex: '1 1 280px' }}>
                <span style={{ display: 'block', fontWeight: 600, color: 'var(--text-1)' }}>{t('home:account.why')}</span>
                <span style={{ color: 'var(--text-2)' }}>{t('home:account.whyNote')}</span>
              </span>
              <Button onClick={onSignIn}>{t('home:account.signIn')}</Button>
            </div>
          )}
        </div>
      </main>

      {selected && <MachineDetails row={selected} stale={stale} onConnect={connect} onClose={closeDetails} />}
    </div>
  );
}
