import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { ConfirmProvider } from '@pd/ui';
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
import { useConnectGate } from './auth/useConnectGate';
import { createOsNotifier } from './lib/osNotify';
import { formatPeerId } from '@pd/viewer';
import type { Session, SessionState } from './types';

// Created once at module scope so its dedup set survives re-renders of App.
const osNotifier = createOsNotifier();

interface AppInnerProps {
  sessions: Session[];
  setSessions: Dispatch<SetStateAction<Session[]>>;
}

function AppInner({ sessions, setSessions }: AppInnerProps) {
  const [activeTab, setActiveTab] = useState<'home' | 'settings' | string>('home');
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('general');
  // Sign-in asked for from the menu, with no connection waiting behind it.
  const [signInOpen, setSignInOpen] = useState(false);
  const { status, start } = useAgentContext();
  const { settings } = useSettingsContext();
  const { user, signIn } = useAuth();
  const { machines } = useMachineList();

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
    setActiveTab(peerId);
  }, [setSessions]);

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

  return (
    <div style={{ fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif', background: 'var(--bg-base)', height: '100%', display: 'flex', flexDirection: 'column', color: 'var(--text-1)', overflow: 'hidden' }}>
      <ApprovalDialog />
      <UpdateDialog />
      <TitleBar />

      {/* Tabs are for moving between sessions; with none open there is nothing
          to move between, and the menu on the home screen has the settings. */}
      {sessions.length > 0 && (
        <TabBar
          sessions={sessions}
          nameOf={id => machines.find(m => m.peer_id === id)?.name ?? formatPeerId(id)}
          activeTab={activeTab}
          onTabSelect={setActiveTab}
          onTabClose={handleCloseSession}
          onSettings={() => openSettings('general')}
        />
      )}

      {/* Content area */}
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        <div style={{ display: activeTab === 'home' ? 'flex' : 'none', height: '100%', flexDirection: 'column' }}>
          <HomeScreen onConnect={handleConnect} onSignIn={() => setSignInOpen(true)} onSettings={openSettings} />
        </div>
        {activeTab === 'settings' && (
          <SettingsScreen initialPage={settingsPage} onBack={() => setActiveTab('home')} />
        )}
        {sessions.map(session => (
          <div key={session.id} style={{ display: activeTab === session.id ? 'flex' : 'none', height: '100%', flexDirection: 'column' }}>
            <ViewerTab
              session={session}
              signalingUrl={signalingUrl}
              onStateChange={handleStateChange}
              onClose={() => handleCloseSession(session.id)}
              onOtherAccount={() => setSignInOpen(true)}
              toolbarPosition={settings.toolbar_position}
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
