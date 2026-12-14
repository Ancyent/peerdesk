import { useCallback, useEffect, useMemo, useRef } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ConfirmProvider } from '@pd/ui';
import { NotifyRoot } from '../NotifyRoot';
import { AuthContext } from '../auth/AuthContext';
import { MachinesContext } from '../machines/MachinesContext';
import { TitleFrame } from '../components/TitleBar';
import { WindowControls } from '../components/WindowControls';
import { ViewerTab } from '../screens/ViewerTab';
import i18n from '../i18n';
import type { Session, SessionState } from '../types';
import { useMainWindow } from './bridge';

const coverScreen = (on: boolean) => getCurrentWindow().setFullscreen(on);
const notHere = () => Promise.reject(new Error('only in the main window'));

/** One machine being viewed, in a window of its own. */
export function SessionWindow({ peerId }: { peerId: string }) {
  const { shared, services } = useMainWindow(getCurrentWindow().label);
  const session = useMemo<Session>(() => ({ id: peerId, state: 'connecting' }), [peerId]);

  const language = shared?.language;
  useEffect(() => { if (language && language !== i18n.language) void i18n.changeLanguage(language); }, [language]);

  const report = useCallback((id: string, state: SessionState) => { services.report(id, state).catch(() => {}); }, [services]);

  // Closed from the taskbar or with Alt+F4: the session ends properly first,
  // so the other side does not wait for a connection that is gone.
  const hangUp = useRef<(() => void) | null>(null);
  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    getCurrentWindow().onCloseRequested(() => { hangUp.current?.(); })
      .then((unlisten) => { if (gone) unlisten(); else stop = unlisten; })
      .catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);

  const auth = useMemo(() => shared && {
    user: shared.user, accessToken: shared.accessToken,
    ensureFreshToken: services.ensureFreshToken, connectTicket: services.connectTicket,
    signIn: notHere, signOut: () => {},
  }, [shared, services]);
  const machines = useMemo(() => shared && {
    machines: shared.machines, places: [], status: 'ready' as const, isAdmin: false, latest: null, refresh: () => {},
    iceServers: services.iceServers, savedPassword: services.savedPassword,
    savePassword: services.savePassword, forgetPassword: services.forgetPassword, setAutoUpdate: notHere,
    loadPlaces: notHere, rename: notHere, place: notHere,
  }, [shared, services]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', color: 'var(--text-1)', background: 'var(--bg-base)' }}>
      {!shared || !auth || !machines ? <TitleFrame>{null}</TitleFrame> : (
        <NotifyRoot>
          <ConfirmProvider>
            <AuthContext.Provider value={auth}>
              <MachinesContext.Provider value={machines}>
                <ViewerTab
                  session={session}
                  signalingUrl={shared.signalingUrl}
                  onStateChange={report}
                  onClose={() => { getCurrentWindow().close().catch(() => {}); }}
                  onOtherAccount={() => { services.signIn().catch(() => {}); }}
                  toolbarPosition={shared.toolbarPosition}
                  prefs={shared.prefs}
                  coverScreen={coverScreen}
                  windowControls={<WindowControls />}
                  hangUpRef={hangUp}
                />
              </MachinesContext.Provider>
            </AuthContext.Provider>
          </ConfirmProvider>
        </NotifyRoot>
      )}
    </div>
  );
}
