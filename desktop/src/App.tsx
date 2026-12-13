import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { ConfirmProvider, useNotify } from '@pd/ui';
import { NotifyRoot } from './NotifyRoot';
import { HomeScreen } from './screens/HomeScreen';
import { SettingsScreen, type SettingsPage } from './screens/SettingsScreen';
import { ViewerTab } from './screens/ViewerTab';
import { TabBar } from './components/TabBar';
import { TitleBar } from './components/TitleBar';
import { ApprovalDialog } from './components/ApprovalDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { AppProvider, useAgentContext, useSettingsContext } from './context/AppContext';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { MachinesProvider, useMachineList } from './machines/MachinesContext';
import { LoginModal } from './auth/LoginModal';
import { lastAccess } from './host/lastAccess';
import { useConnectGate } from './auth/useConnectGate';
import { createOsNotifier } from './lib/osNotify';
import { addRecent, getRecents } from './lib/recents';
import { desktopClipboard } from './lib/desktopClipboard';
import { isAndroid } from './lib/platform';
import { endVisitorSession, pauseVisitor, useVisitor } from './host/visitor';
import { trayItems, useTrayMenu } from './host/trayMenu';
import { openSessionWindow, useServeSessions } from './sessions/bridge';
import { sessionPrefs } from './sessions/prefs';
import { formatPeerId } from '@pd/viewer';
import type { AppSettings, Session, SessionState } from './types';

// Created once at module scope so its dedup set survives re-renders of App.
const osNotifier = createOsNotifier();

/** Each session gets a window of its own. A phone has one window, so there
 *  they are tabs in it. */
const IN_TABS = isAndroid;
/** Machines offered in the tray menu. */
const TRAY_RECENT = 5;

interface AppInnerProps {
  sessions: Session[];
  setSessions: Dispatch<SetStateAction<Session[]>>;
}

function AppInner({ sessions, setSessions }: AppInnerProps) {
  const [activeTab, setActiveTab] = useState<'home' | 'settings' | string>('home');
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('general');
  // Sign-in asked for from the menu, with no connection waiting behind it.
  const [signInOpen, setSignInOpen] = useState(false);
  const { t, i18n } = useTranslation(['app', 'home', 'notify']);
  const { notify } = useNotify();
  const { status, start } = useAgentContext();
  const { settings, updateSetting } = useSettingsContext();
  const auth = useAuth();
  const { user, signIn } = auth;
  const list = useMachineList();
  const { machines } = list;
  const visitor = useVisitor();
  const nameOf = useCallback((id: string) => machines.find(m => m.peer_id === id)?.name ?? formatPeerId(id), [machines]);

  const signalingUrl = useMemo(() =>
    status.server_url
      ? status.server_url.replace(/^https:\/\//, 'wss://').replace(/^http:\/\//, 'ws://') + '/ws'
      : 'ws://localhost:8001/ws',
  [status.server_url]);

  const startedRef = useRef(false);
  useEffect(() => {
    if (!startedRef.current && !status.running) {
      startedRef.current = true;
      start();
    }
  }, [status.running, start]);

  const openSession = useCallback((peerId: string) => {
    setSessions(prev => {
      if (prev.find(s => s.id === peerId)) return prev;
      return [...prev, { id: peerId, state: 'connecting' as SessionState }];
    });
    if (IN_TABS) { setActiveTab(peerId); return; }
    openSessionWindow(peerId, nameOf(peerId)).catch((e) => {
      setSessions(prev => prev.filter(s => s.id !== peerId));
      notify.error(t('notify:sessionWindowFailed'), { detail: String(e) });
    });
  }, [setSessions, nameOf, notify, t]);

  // Hosting works with no account at all, so this stays ungated until the
  // moment someone tries to connect *out* — that is the one action that
  // needs to know who is asking. Not signed in: the gate parks the peer id
  // and surfaces the modal instead of opening the session; see
  // useConnectGate.ts for why that hand-off goes through a ref rather than a
  // plain closure over `pendingConnect`.
  const { pendingConnect, requestConnect: handleConnect, cancel: cancelPendingConnect, handleSignIn } =
    useConnectGate(user, signIn, openSession);

  const openSettings = (page: SettingsPage) => {
    setSettingsPage(page);
    setActiveTab('settings');
  };

  const handleStateChange = useCallback((id: string, state: SessionState, error?: string) => {
    setSessions(prev => prev.map(s => s.id === id ? { ...s, state, error } : s));
  }, [setSessions]);

  const handleCloseSession = useCallback((id: string) => {
    setSessions(prev => prev.filter(s => s.id !== id));
    setActiveTab(prev => prev === id ? 'home' : prev);
  }, [setSessions]);

  const signInHere = async () => {
    setSignInOpen(true);
    await invoke('focus_main_window');
  };
  useServeSessions(IN_TABS ? [] : sessions.map(s => s.id), {
    user, accessToken: auth.accessToken, machines, signalingUrl,
    language: i18n.language, toolbarPosition: settings.toolbar_position, prefs: sessionPrefs(settings),
  }, {
    ensureFreshToken: auth.ensureFreshToken, connectTicket: auth.connectTicket,
    iceServers: list.iceServers, savedPassword: list.savedPassword,
    savePassword: list.savePassword, forgetPassword: list.forgetPassword,
    signIn: signInHere,
    report: async (id, state) => handleStateChange(id, state),
  }, handleCloseSession);

  const hostFailed = (e: unknown) => notify.error(t('notify:endSessionFailed'), { detail: String(e) });
  useTrayMenu(
    trayItems({
      status, settings, visitor,
      recent: getRecents().slice(0, TRAY_RECENT).map(r => ({ peerId: r.peerId, name: nameOf(r.peerId) })),
    }, t),
    visitor ? t('app:tray.connected', { name: visitor.name ?? visitor.remote_ip }) : '{name}',
    (id) => {
      if (id === 'end') endVisitorSession().catch(hostFailed);
      else if (id === 'take' || id === 'give') pauseVisitor(id === 'take').catch(hostFailed);
      else if (id === 'access') updateSetting('access_mode', settings.access_mode === 'no_incoming' ? lastAccess() : 'no_incoming');
      else if (id === 'copy') {
        const own = formatPeerId(status.peer_id);
        desktopClipboard.writeText(status.password ? t('home:thisDevice.invite', { id: own, password: status.password }) : own)
          .catch(() => notify.error(t('notify:clipboardFailed')));
      } else if (id === 'settings') {
        openSettings('general');
        invoke('focus_main_window').catch(() => {});
      } else if (id.startsWith('open:')) {
        const peerId = id.slice('open:'.length);
        // The sign-in it may need is in this window.
        if (!user) invoke('focus_main_window').catch(() => {});
        addRecent(peerId);
        handleConnect(peerId);
      }
    },
  );

  return (
    <div style={{ fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif', background: 'var(--bg-base)', height: '100%', display: 'flex', flexDirection: 'column', color: 'var(--text-1)', overflow: 'hidden' }}>
      <ApprovalDialog />
      <UpdateDialog />
      <TitleBar />

      {/* Tabs are for moving between sessions; with none open there is nothing
          to move between, and the menu on the home screen has the settings.
          On a desktop the taskbar does that. */}
      {IN_TABS && sessions.length > 0 && (
        <TabBar
          sessions={sessions}
          nameOf={nameOf}
          activeTab={activeTab}
          onTabSelect={setActiveTab}
          onTabClose={handleCloseSession}
          onSettings={() => openSettings('general')}
        />
      )}

      {/* Content area */}
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        <div style={{ display: activeTab === 'home' ? 'flex' : 'none', height: '100%', flexDirection: 'column' }}>
          <HomeScreen visitor={visitor} onConnect={handleConnect} onSignIn={() => setSignInOpen(true)} onSettings={openSettings} />
        </div>
        {activeTab === 'settings' && (
          <SettingsScreen initialPage={settingsPage} onBack={() => setActiveTab('home')} onSignIn={() => setSignInOpen(true)} />
        )}
        {IN_TABS && sessions.map(session => (
          <div key={session.id} style={{ display: activeTab === session.id ? 'flex' : 'none', height: '100%', flexDirection: 'column' }}>
            <ViewerTab
              session={session}
              signalingUrl={signalingUrl}
              onStateChange={handleStateChange}
              onClose={() => handleCloseSession(session.id)}
              onOtherAccount={() => setSignInOpen(true)}
              toolbarPosition={settings.toolbar_position}
              prefs={sessionPrefs(settings)}
            />
          </div>
        ))}
      </div>

      {(pendingConnect || signInOpen) && (
        <LoginModal
          onSignIn={async (email, password, code) => {
            await handleSignIn(email, password, code);
            setSignInOpen(false);
          }}
          onCancel={() => {
            cancelPendingConnect();
            setSignInOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** Sits between AppProvider and AppInner. AuthProvider must wrap AppInner
 *  (which calls useAuth), but AuthProvider also needs `serverUrl` from
 *  useAgentContext() and `sessionActive` derived from the sessions list —
 *  and useAgentContext only works inside AppProvider's subtree, which rules
 *  out reading it in the top-level `App` below. So `sessions` moves up one
 *  layer, into this component, rather than staying local to AppInner. */
function AuthedApp() {
  const { status } = useAgentContext();
  const [sessions, setSessions] = useState<Session[]>([]);
  const sessionActive = useMemo(() => sessions.some(s => s.state === 'connected'), [sessions]);

  return (
    <AuthProvider serverUrl={status.server_url ?? ''} sessionActive={sessionActive}>
      <MachinesProvider>
        <AppInner sessions={sessions} setSessions={setSessions} />
      </MachinesProvider>
    </AuthProvider>
  );
}

export default function App() {
  return (
    <NotifyRoot onExternal={osNotifier}>
      <ConfirmProvider>
        <AppProvider>
          <AuthedApp />
        </AppProvider>
      </ConfirmProvider>
    </NotifyRoot>
  );
}
