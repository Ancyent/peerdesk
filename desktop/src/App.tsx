import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { ConfirmProvider } from '@pd/ui';
import { NotifyRoot } from './NotifyRoot';
import { HomeScreen } from './screens/HomeScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { ViewerTab } from './screens/ViewerTab';
import { StatusBar } from './components/StatusBar';
import { TabBar } from './components/TabBar';
import { TitleBar } from './components/TitleBar';
import { ApprovalDialog } from './components/ApprovalDialog';
import { UpdateDialog } from './components/UpdateDialog';
import { UpdateBadge } from './components/UpdateBadge';
import { AppProvider, useAgentContext, useSettingsContext } from './context/AppContext';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { LoginModal } from './auth/LoginModal';
import { useConnectGate } from './auth/useConnectGate';
import { createOsNotifier } from './lib/osNotify';
import type { Session, SessionState } from './types';

// Created once at module scope so its dedup set survives re-renders of App.
const osNotifier = createOsNotifier();

interface AppInnerProps {
  sessions: Session[];
  setSessions: Dispatch<SetStateAction<Session[]>>;
}

function AppInner({ sessions, setSessions }: AppInnerProps) {
  const [activeTab, setActiveTab] = useState<'home' | 'settings' | string>('home');
  const { status, start } = useAgentContext();
  const { settings } = useSettingsContext();
  const { user, signIn } = useAuth();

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
      <UpdateBadge />
      <TitleBar />

      <StatusBar approvalStatus={status.approval_status} serverUrl={status.server_url} />

      <TabBar
        sessions={sessions}
        activeTab={activeTab}
        onTabSelect={setActiveTab}
        onTabClose={handleCloseSession}
        onSettings={() => setActiveTab('settings')}
      />

      {/* Content area */}
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        <div style={{ display: activeTab === 'home' ? 'flex' : 'none', height: '100%', flexDirection: 'column' }}>
          <HomeScreen onConnect={handleConnect} />
        </div>
        {activeTab === 'settings' && (
          <SettingsScreen onBack={() => setActiveTab('home')} />
        )}
        {sessions.map(session => (
          <div key={session.id} style={{ display: activeTab === session.id ? 'flex' : 'none', height: '100%', flexDirection: 'column' }}>
            <ViewerTab
              session={session}
              signalingUrl={signalingUrl}
              onStateChange={handleStateChange}
              onClose={() => handleCloseSession(session.id)}
              toolbarPosition={settings.toolbar_position}
            />
          </div>
        ))}
      </div>

      {pendingConnect && (
        <LoginModal onSignIn={handleSignIn} onCancel={cancelPendingConnect} />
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
      <AppInner sessions={sessions} setSessions={setSessions} />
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
