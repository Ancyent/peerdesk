import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { HostAccessPage } from '../host/HostAccessPage';
import type { Visitor } from '../host/visitor';
import { useHomeList } from '../machines/useHomeList';
import type { SettingsPage } from './SettingsScreen';
import { ConnectBar } from '../components/home/ConnectBar';
import { MachineDetails } from '../components/home/MachineDetails';
import { MachineTable } from '../components/home/MachineTable';
import { ServerDown } from '../components/home/ServerDown';
import { Sidebar } from '../components/home/Sidebar';
import { ThisMachinePanel } from '../components/home/ThisMachinePanel';
import { useHomeStyles } from '../components/home/homeStyles';

interface Props {
  /** Who is connected to this machine now. */
  visitor?: Visitor | null;
  onConnect: (peerId: string) => void;
  onSignIn: () => void;
  onSettings: (page: SettingsPage) => void;
}

/** The main window: this machine on the left, the machines to connect to on
 *  the right. Works signed out (by ID only); an account adds the list. */
export function HomeScreen({ visitor = null, onConnect, onSignIn, onSettings }: Props) {
  useHomeStyles();
  const { t } = useTranslation('home');
  const home = useHomeList(onConnect);
  const { user, signedIn, stale, scope, searching, visible, connect, setQuery } = home;
  const [hostOpen, setHostOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = hostOpen ? null : home.rows.find(r => r.peerId === selectedId && r.name !== null) ?? null;

  const closeDetails = () => {
    const id = selectedId;
    setSelectedId(null);
    document.querySelector<HTMLElement>(`[data-pd-row-name][data-peer="${id}"]`)?.focus();
  };

  return (
    <div data-pd-home data-details={selected ? '' : undefined}>
      <Sidebar
        panel={<ThisMachinePanel serverReachable={home.reachable} visitor={visitor} open={hostOpen} onDetails={() => setHostOpen(true)} />}
        scopes={home.scopes}
        places={home.places}
        current={searching || hostOpen ? null : scope}
        onPick={s => { home.pick(s); setQuery(''); setHostOpen(false); }}
        userLabel={user ? user.name || user.email : null}
        onSignIn={home.server ? onSignIn : undefined}
        onSettings={() => onSettings('general')}
      />

      <main data-pd-home-main>
        {hostOpen && <div data-pd-home-body><HostAccessPage visitor={visitor} onSetUp={() => onSettings('access')} /></div>}
        <div data-pd-home-body hidden={hostOpen}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <h1 style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.01em', color: 'var(--text-1)' }}>{t('home:connect.title')}</h1>
            <ConnectBar query={home.query} onQuery={setQuery} target={home.target} matches={visible.length} signedIn={signedIn} onConnect={connect} />
          </div>

          {home.down && <ServerDown onRetry={home.retry} />}

          <section>
            <h2 style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 6 }}>
              {home.title}
            </h2>
            {visible.length > 0
              ? <MachineTable rows={visible} stale={stale} selectedId={selected?.peerId ?? null} onSelect={setSelectedId} onConnect={connect} />
              : home.empty()}
          </section>

          {!signedIn && home.server && (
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
