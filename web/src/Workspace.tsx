import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isPeerId } from '@pd/machines';
import { ConnectSheet, type Failure } from '@pd/viewer';
import { api, ApiError, type MachineOut } from './api/client';
import type { Place } from './App';
import { useAuth } from './auth/useAuth';
import { AppShell, type AppPage } from './components/AppShell';
import { OrgTree, type OrgNode } from './components/OrgTree';
import { listFor } from './machines/lists';
import { useMachinesData } from './machines/MachinesContext';
import { AccountSettingsPage } from './pages/AccountSettingsPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { BrandingPage } from './pages/BrandingPage';
import { coerceOs } from './pages/downloads/osData';
import { DownloadsPage } from './pages/DownloadsPage';
import { MachinesPage } from './pages/MachinesPage';
import { OrganizationPage } from './pages/OrganizationPage';
import { SettingsPage } from './pages/SettingsPage';
import { TeamPage } from './pages/TeamPage';
import type { RoutablePage } from './routing/paths';
import { useViewerDeepLink } from './routing/useViewerDeepLink';
import { SessionPage } from './viewer/SessionPage';

/** What a session is opened for: a machine of the account, or a bare ID. */
interface Target { peerId: string; machine: MachineOut | null; }

/** A /viewer address whose machine could not be looked up. */
const lookupFailure = (e: unknown): Failure => (e instanceof ApiError && e.status === 404
  ? { kind: 'noAccess', key: 'viewer:errors.accessRequired', retryable: false }
  : { kind: 'other', key: 'viewer:errors.signalingUnreachable', retryable: true });

/** The server refuses a member everything on these. */
const ADMIN_PAGES: RoutablePage[] = ['api-keys', 'branding', 'team', 'account-settings'];

interface Props {
  place: Place;
  go: (page: RoutablePage, sub?: string | null, params?: Record<string, string>) => void;
}

/** Everything behind the sign-in: the pages in their frame, or one session. */
export function Workspace({ place, go }: Props) {
  const { t } = useTranslation(['viewer', 'common']);
  const { accessToken, role } = useAuth();
  const { machines, places, sorted, refresh, noteRecent } = useMachinesData();
  const [orgNode, setOrgNode] = useState<OrgNode>({ type: 'all' });
  const [opened, setOpened] = useState<Target | null>(null);
  const [linkFailure, setLinkFailure] = useState<Failure | null>(null);
  const isAdmin = role === 'admin';
  const inViewer = place.page === 'viewer' && place.sub !== null;

  // Going anywhere else ends the session, also with the browser's Back.
  const [visit, setVisit] = useState(place.visit);
  if (visit !== place.visit) {
    setVisit(place.visit);
    setOpened(null);
    setLinkFailure(null);
  }

  const start = (target: Target) => {
    noteRecent(target.peerId);
    setOpened(target);
  };
  // The address decides; this session follows from it like one in a new tab,
  // only without asking for a machine that is already here.
  const connect = (peerId: string) => go('viewer', machines.find(m => m.peer_id === peerId)?.id ?? peerId);
  const here = inViewer && !opened && !linkFailure ? machines.find(m => m.id === place.sub || m.peer_id === place.sub) : undefined;
  const close = () => go('machines');

  useViewerDeepLink<Target>({
    // Nothing open and nothing failed: an address nothing else has handled yet.
    enabled: accessToken !== null && inViewer && !opened && !linkFailure,
    machineId: place.sub,
    fetchMachine: async (id) => {
      if (here) return { peerId: here.peer_id, machine: here };
      if (!accessToken) throw new Error('not signed in');
      if (!isPeerId(id)) {
        const machine = await api.machines.get(accessToken, id);
        return { peerId: machine.peer_id, machine };
      }
      const machine = (await api.machines.list(accessToken)).find(m => m.peer_id === id) ?? null;
      return { peerId: id, machine };
    },
    onMachine: start,
    onFailed: e => setLinkFailure(lookupFailure(e)),
  });

  if (inViewer) {
    // Keyed: another machine is another session.
    if (opened) return <SessionPage key={opened.peerId} peerId={opened.peerId} machine={opened.machine} onClose={close} />;
    if (linkFailure) return (
      <div style={{ display: 'flex', minHeight: '100dvh' }}>
        <ConnectSheet
          t={t} name={t('viewer:sheet.thatMachine')} phase="failed" failure={linkFailure}
          waiting={false} usingSaved={false} canRemember={false}
          onConnect={() => {}} onAgain={() => setLinkFailure(null)} onClose={close}
        />
      </div>
    );
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-3)' }}>{t('common:loading')}</div>
    );
  }

  const refused = role !== null && !isAdmin && ADMIN_PAGES.includes(place.page);
  const page: AppPage = refused || ['login', 'register', 'invite', 'viewer'].includes(place.page) ? 'machines' : place.page as AppPage;
  const keyId = place.params.key;
  const list = listFor(place.params.list ?? (keyId ? 'all' : undefined), sorted, places);

  return (
    <AppShell
      page={page} list={page === 'machines' && !keyId ? list : null}
      onNavigate={(p, params) => go(p, null, params)}
      contextPanel={page === 'organization'
        ? <OrgTree selected={orgNode} onSelect={setOrgNode} machineCounts={{}} onChanged={() => { void refresh(); }} />
        : undefined}
    >
      {page === 'machines' && (
        <MachinesPage
          key={place.visit} list={list} keyId={keyId} onConnect={connect}
          onClearKey={() => go('machines', null, { list: 'all' })} onDownloads={() => go('downloads')}
        />
      )}
      {page === 'organization' && <OrganizationPage onConnect={connect} orgNode={orgNode} />}
      {page === 'api-keys' && isAdmin && <ApiKeysPage onNavigateToMachines={key => go('machines', null, { key })} />}
      {page === 'downloads' && <DownloadsPage os={coerceOs(place.sub)} onOsChange={os => go('downloads', os)} />}
      {page === 'branding' && isAdmin && <BrandingPage />}
      {page === 'settings' && <SettingsPage />}
      {page === 'team' && isAdmin && <TeamPage />}
      {page === 'account-settings' && isAdmin && <AccountSettingsPage />}
    </AppShell>
  );
}
