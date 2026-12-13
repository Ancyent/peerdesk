import { useState, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from './auth/useAuth';
import { api, ApiError, type MachineOut } from './api/client';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { MachinesPage } from './pages/MachinesPage';
import { OrganizationPage } from './pages/OrganizationPage';
import { DownloadsPage } from './pages/DownloadsPage';
import { BrandingPage } from './pages/BrandingPage';
import { SettingsPage } from './pages/SettingsPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { TeamPage } from './pages/TeamPage';
import { AccountSettingsPage } from './pages/AccountSettingsPage';
import { InvitePage } from './pages/InvitePage';
import { AppShell, type AppPage } from './components/AppShell';
import { OrgTree, type OrgNode } from './components/OrgTree';
import { ConnectSheet, type Failure } from '@pd/viewer';
import { SessionPage } from './viewer/SessionPage';
import { parsePath, type RoutablePage } from './routing/paths';
import { useRoute } from './routing/useRoute';
import { useViewerDeepLink } from './routing/useViewerDeepLink';
import { coerceOs, type OsId } from './pages/downloads/osData';
import { useThemeRuntime } from './theme/useThemeRuntime';

type FullPage = AppPage | 'login' | 'register' | 'viewer' | 'invite';

/** A /viewer address whose machine could not be looked up. */
const lookupFailure = (e: unknown): Failure => (e instanceof ApiError && e.status === 404
  ? { kind: 'noAccess', key: 'viewer:errors.accessRequired', retryable: false }
  : { kind: 'other', key: 'viewer:errors.signalingUnreachable', retryable: true });

export default function App() {
  const { t } = useTranslation(['viewer', 'common']);
  const { user, loading, accessToken, role, activeAccountId } = useAuth();
  const initialRoute = parsePath(window.location.pathname, window.location.search);
  const [page, setPage] = useState<FullPage>(initialRoute.page);
  // The account's theme on every page; its in-session stylesheet only while
  // the viewer is open (from connecting to disconnect).
  useThemeRuntime(user ? activeAccountId : null, page === 'viewer');
  const [downloadsOs, setDownloadsOs] = useState<OsId>(coerceOs(initialRoute.sub));
  const [inviteToken, setInviteToken] = useState<string | null>(
    initialRoute.page === 'invite' ? initialRoute.sub : null,
  );
  const [machineKeyFilter, setMachineKeyFilter] = useState<string | undefined>(
    initialRoute.params.key,
  );
  const [viewerMachineId, setViewerMachineId] = useState<string | null>(
    initialRoute.page === 'viewer' ? initialRoute.sub : null,
  );
  // The machine a session is open for, and for whom: it does not outlive them.
  const [opened, setOpened] = useState<{ machine: MachineOut; userId: string } | null>(null);
  const sessionMachine = opened && opened.userId === user?.id ? opened.machine : null;
  const [linkFailure, setLinkFailure] = useState<Failure | null>(null);
  const [orgNode, setOrgNode] = useState<OrgNode>({ type: 'all' });
  const navigate = useRoute((p, sub, params) => {
    // Leaving the viewer unmounts it, which ends the session.
    setOpened(null);
    setLinkFailure(null);
    // Fix 2: if an authed user pops back to a login/register URL, redirect to machines
    if (user && (p === 'login' || p === 'register')) {
      window.history.replaceState({}, '', '/machines');
      setPage('machines');
      return;
    }
    setPage(p);
    if (p === 'downloads') setDownloadsOs(coerceOs(sub));
    if (p === 'invite') setInviteToken(sub);
    if (p === 'machines') setMachineKeyFilter(params.key);
    if (p === 'viewer') setViewerMachineId(sub);
  });
  const go = useCallback((p: RoutablePage, sub?: string) => {
    navigate(p, sub ?? null);
    setPage(p);
    if (p === 'downloads') setDownloadsOs(coerceOs(sub ?? null));
    if (p === 'invite') setInviteToken(sub ?? null);
    if (p === 'machines') setMachineKeyFilter(undefined);
  }, [navigate]);

  // Deep-link from ApiKeysPage's machine-count link: not a plain section
  // change (pathFor has no notion of query strings), so it writes the URL
  // itself rather than going through `navigate`.
  const goToMachinesFilteredByKey = (keyId: string) => {
    window.history.pushState({}, '', `/machines?key=${encodeURIComponent(keyId)}`);
    setMachineKeyFilter(keyId);
    setPage('machines');
  };

  // After login, don't linger on /login or /register.
  useEffect(() => {
    if (user && (page === 'login' || page === 'register')) go('machines');
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  const openSession = (machine: MachineOut) => {
    if (!user) return;
    navigate('viewer', machine.id);
    setViewerMachineId(machine.id);
    setLinkFailure(null);
    setOpened({ machine, userId: user.id });
    setPage('viewer');
  };
  const closeSession = () => { setOpened(null); setLinkFailure(null); go('machines'); };

  useViewerDeepLink({
    // Nothing open and nothing failed: an address nothing else has handled yet.
    enabled: !!user && !!accessToken && page === 'viewer' && !sessionMachine && !linkFailure,
    machineId: viewerMachineId,
    // `enabled` already requires a token, but TypeScript cannot narrow it
    // through the object, and a non-null assertion would add a lint error to a
    // count that must not rise.
    fetchMachine: (id) => accessToken
      ? api.machines.get(accessToken, id)
      : Promise.reject(new Error('not signed in')),
    onMachine: openSession,
    onFailed: e => setLinkFailure(lookupFailure(e)),
  });

  if (loading) return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-3)' }}>{t('common:loading')}</div>
  );

  if (!user) {
    if (page === 'invite' && inviteToken) return <InvitePage token={inviteToken} />;
    if (page === 'register') return <RegisterPage onGoLogin={() => go('login')} />;
    return <LoginPage onGoRegister={() => go('register')} />;
  }

  // Fix 2: an authed user who navigated back to /login or /register sees machines
  const effectivePage: FullPage = user && (page === 'login' || page === 'register') ? 'machines' : page;

  // A signed-in user can also open an invite link (e.g. to join a second
  // account) -- InvitePage itself branches on whether useAuth() has a user.
  if (effectivePage === 'invite') return <InvitePage token={inviteToken ?? ''} />;

  if (effectivePage === 'viewer' && (sessionMachine || viewerMachineId)) {
    // Keyed: another machine is another session.
    if (sessionMachine) return <SessionPage key={sessionMachine.id} machine={sessionMachine} onClose={closeSession} />;
    if (linkFailure) return (
      <div style={{ display: 'flex', minHeight: '100dvh' }}>
        <ConnectSheet
          t={t} name={t('viewer:sheet.thatMachine')} phase="failed" failure={linkFailure}
          waiting={false} usingSaved={false} canRemember={false}
          onConnect={() => {}} onAgain={() => setLinkFailure(null)} onClose={closeSession}
        />
      </div>
    );
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: 'var(--text-3)' }}>{t('common:loading')}</div>
    );
  }

  const shellPage: AppPage = ['login', 'register', 'viewer'].includes(effectivePage) ? 'machines' : effectivePage as AppPage;

  const orgPanel = effectivePage === 'organization'
    ? <OrgTree selected={orgNode} onSelect={setOrgNode} machineCounts={{}} />
    : undefined;

  return (
    <AppShell page={shellPage} onNavigate={p => go(p)} contextPanel={orgPanel}>
      {effectivePage === 'machines'      && <MachinesPage onConnect={openSession} filterKeyId={machineKeyFilter} />}
      {effectivePage === 'organization'  && <OrganizationPage onConnect={openSession} orgNode={orgNode} />}
      {effectivePage === 'api-keys'      && <ApiKeysPage onNavigateToMachines={goToMachinesFilteredByKey} />}
      {effectivePage === 'downloads'     && <DownloadsPage os={downloadsOs} onOsChange={(o) => go('downloads', o)} />}
      {effectivePage === 'branding'      && role === 'admin' && <BrandingPage />}
      {effectivePage === 'settings'      && <SettingsPage />}
      {effectivePage === 'team'          && role === 'admin' && <TeamPage />}
      {effectivePage === 'account-settings' && role === 'admin' && <AccountSettingsPage />}
    </AppShell>
  );
}
