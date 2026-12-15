import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getTokens, obtainConnectTicket } from '@pd/auth';
import { useRemoteAudio } from '@pd/audio';
import { ClipboardPanel, browserClipboard, useClipboardSync } from '@pd/clipboard';
import { useNotify } from '@pd/ui';
import {
  ConnectSheet, FullscreenPill, SessionBar, SessionNotice, StatsOverlay,
  formatAgo, formatPeerId, isMac, saveScreenshot, sendKeyCombo, sessionFlexDirection, toIceServers, toToolbarPosition,
  useOwnPointer, useSavedPassword, useSessionFullscreen, useStats, useViewerSession,
  VIDEO_FORMAT_KEY, toVideoFormat,
} from '@pd/viewer';
import { api, type MachineOut } from '../api/client';
import { useAuth } from '../auth/useAuth';
import { useBrandingContext } from '../branding/BrandingContext';
import { FilesPanel } from '../components/FilesPanel';
import { TerminalView } from '../components/TerminalView';
import { Viewer, type ViewerHandle } from '../components/Viewer';
import { getConfig } from '../config';
import { brandLogo } from '../hooks/useBranding';
import { useFileTransfer } from '../hooks/useFileTransfer';
import { buildJoin } from '../lib/joinMessage';

interface Props {
  peerId: string;
  /** The account's record of it; null for an ID that is not in its list. */
  machine: MachineOut | null;
  onClose: () => void;
}

/** STUN and relay servers from the API. Without a relay, machines on different
 *  networks connect but show nothing. */
async function iceServers(): Promise<RTCIceServer[]> {
  const token = getTokens()?.access;
  if (!token) return [];
  return toIceServers(await api.turn.credentials(token));
}

/** This browser's choice, not the account's: it is about its keyboard. */
const CMD_KEY = 'pd-cmd-as-ctrl';

/** The session is over when this unmounts. */
export function SessionPage({ peerId, machine, onClose }: Props) {
  const { t, i18n } = useTranslation(['viewer', 'common']);
  const { notify } = useNotify();
  const { user, accessToken, setSessionActive } = useAuth();
  const branding = useBrandingContext();
  // The customer's own logo, else the active theme's, else none: the name then.
  const logo = brandLogo(branding);
  const name = machine?.name ?? formatPeerId(peerId);

  const signedIn = <T,>(run: (token: string) => Promise<T>): Promise<T> =>
    accessToken ? run(accessToken) : Promise.reject(new Error('not signed in'));
  const password = useSavedPassword({
    userId: user?.id ?? null, machine,
    fetchPassword: id => signedIn(token => api.machines.getSavedPassword(token, id)).then(r => r.password),
    save: (id, typed) => signedIn(token => api.machines.saveSavedPassword(token, id, typed)),
    forget: id => signedIn(token => api.machines.clearSavedPassword(token, id)),
    onSaveFailed: () => notify.error(t('viewer:sheet.saveFailed')),
  });

  const viewerRef = useRef<ViewerHandle>(null);
  const clipboardReceiveRef = useRef<((raw: unknown) => void) | null>(null);
  const s = useViewerSession({
    url: getConfig().signalingUrl,
    iceServers,
    videoFormat: () => toVideoFormat(localStorage.getItem(VIDEO_FORMAT_KEY)),
    onClipboard: raw => clipboardReceiveRef.current?.(raw),
    canAsk: password.ready,
    // Team access: the API decides whether this user may reach the machine and
    // signs the answer; signaling accepts each ticket once, so every request
    // gets its own. Best-effort: see obtainConnectTicket.
    ask: async (send) => {
      const ticket = await obtainConnectTicket(accessToken, peerId, api.connect.ticket);
      // Read after the call above, which refreshes a token that ran out while
      // the computer slept.
      send(buildJoin(peerId, password.current(), getTokens()?.access ?? accessToken, ticket));
    },
    onLosing: () => viewerRef.current?.holdPicture(),
    onJoined: password.accepted,
    onFailed: f => password.failed(f.kind === 'wrongPassword'),
  });
  const { phase, link } = s;
  const connected = phase === 'connected';
  const over = phase === 'taken' || phase === 'ended' ? phase : null;
  const inSession = connected || phase === 'lost' || over !== null;
  const terminal = s.mode === 'terminal';

  // With a saved password there is nothing to ask: start at once.
  useEffect(() => { void password.useSaved(s.connect); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Someone working in a session is not idle, even while it is coming back.
  const busy = connected || (phase === 'lost' && !s.gaveUp);
  useEffect(() => {
    setSessionActive(busy);
    if (!busy) return;
    const id = setInterval(() => setSessionActive(true), 60_000);
    return () => { clearInterval(id); setSessionActive(false); };
  }, [busy, setSessionActive]);

  const sessionRef = useRef<HTMLDivElement>(null);
  const full = useSessionFullscreen(sessionRef, () => viewerRef.current?.focus());
  // They open in the same corner, one at a time.
  const [panel, setPanel] = useState<'files' | 'clipboard' | null>(null);
  // Back to the remote screen, or typing would go nowhere.
  const closePanel = () => { setPanel(null); viewerRef.current?.focus(); };
  const togglePanel = (which: 'files' | 'clipboard') => { if (panel === which) closePanel(); else setPanel(which); };
  const [keepNumbers, setKeepNumbers] = useState(false);
  const [showCursor, setShowCursor] = useState(false);
  const [watchOnly, setWatchOnly] = useState(false);
  const [cmdAsCtrl, setCmdAsCtrl] = useState(() => localStorage.getItem(CMD_KEY) !== '0');
  const keepCmdAsCtrl = (on: boolean) => { setCmdAsCtrl(on); localStorage.setItem(CMD_KEY, on ? '1' : '0'); };

  const pointerOffered = !terminal && s.capabilities?.ownPointer === true;
  const ownPointer = useOwnPointer({ peerId, offered: pointerOffered, connected, watching: watchOnly, tell: link.setOwnPointer });

  const stats = useStats(link.getPc, connected);

  // Two-way clipboard sync, only where the host announced it: an agent older
  // than the feature never sends `clipboard`, and never synced.
  const clipboardOn = connected && !terminal && s.capabilities?.clipboard === true;
  const clipboard = useClipboardSync({
    enabled: clipboardOn,
    send: link.sendClipboard,
    local: browserClipboard,
    // Only takes effect once the browser grants clipboard-read (Chromium);
    // elsewhere sync runs on paste, focus and the panel's buttons.
    pollMs: 1000,
  });
  useEffect(() => { clipboardReceiveRef.current = clipboard.receive; }, [clipboard.receive]);

  // The host's sound, only where the host announced it (agents older than the
  // feature never send `audio`, nor any sound).
  const audioOn = connected && !terminal && s.capabilities?.audio === true;
  const { ref: audioRef, muted: audioMuted, blocked: audioBlocked, toggle: toggleAudio } = useRemoteAudio({ enabled: audioOn, stream: link.audioStream });

  // A connection that came back has a new channel.
  const ftChannel = connected ? link.getFtChannel() : null;
  const { transfer, sendFile, handleMessage: handleFtMessage } = useFileTransfer(ftChannel);
  useEffect(() => {
    if (!ftChannel) return;
    const heard = (e: MessageEvent) => handleFtMessage(e.data as string | ArrayBuffer);
    ftChannel.addEventListener('message', heard);
    return () => ftChannel.removeEventListener('message', heard);
  }, [ftChannel, handleFtMessage]);

  // A file that did not arrive is said even when its panel was closed.
  const fileFailed = transfer?.status === 'error';
  useEffect(() => { if (fileFailed) setPanel('files'); }, [fileFailed]);

  // Typing goes to the remote screen from the moment it is there, again after
  // it came back.
  useEffect(() => { if (connected) viewerRef.current?.focus(); }, [connected]);

  const end = () => { password.cancel(); s.stop(); onClose(); };

  if (!inSession) {
    return (
      <div style={{ display: 'flex', minHeight: '100dvh' }}>
        <ConnectSheet
          t={t} name={name}
          phase={password.fetching ? 'asking' : phase}
          waiting={s.waiting} failure={s.failure}
          usingSaved={password.fetching || password.usingSaved}
          savedRefused={password.refused}
          canRemember={machine !== null}
          lastSeen={machine?.last_seen_at && !machine.is_online ? formatAgo(machine.last_seen_at, i18n.language) : null}
          onConnect={(typed, remember) => { password.useTyped(typed, remember); s.connect(); }}
          onAgain={s.connect}
          onClose={end}
          brand={logo ? <img src={logo} alt={branding.brand_name} /> : branding.brand_name}
        />
      </div>
    );
  }

  // Per user, from the server (users.toolbar_position); null is the default.
  const position = toToolbarPosition(user?.toolbar_position);
  // The agent drops every input event when the host denied it, so stop sending
  // them and stop hiding the pointer as if they land. Most restrictive wins,
  // the same rule the agent applies.
  const viewOnly = !connected || watchOnly || s.capabilities?.input === false;

  return (
    <div
      ref={sessionRef}
      data-testid="viewer-session"
      // The bar is docked beside the remote screen, never over it.
      style={{ height: '100dvh', display: 'flex', flexDirection: sessionFlexDirection(position), background: '#000', overflow: 'hidden', position: 'relative' }}
    >
      {(!full.on || full.barOpen) && (
        <SessionBar
          t={t} name={name} position={position} stats={stats} terminal={terminal}
          link={connected ? 'up' : phase === 'lost' && !s.gaveUp ? 'trying' : 'ended'}
          displays={s.displays} display={s.display} displaysHeld={!s.serverLink}
          onDisplay={(i) => { s.switchDisplay(i); viewerRef.current?.focus(); }}
          quality={s.quality} onQuality={s.setQuality}
          showCursor={showCursor} onShowCursor={setShowCursor}
          keepNumbers={keepNumbers} onKeepNumbers={setKeepNumbers}
          onScreenshot={() => { const video = viewerRef.current?.videoElement; if (video) saveScreenshot(video); }}
          canInput={s.capabilities?.input} watchOnly={watchOnly} onWatchOnly={setWatchOnly}
          canCtrlAltDel={s.capabilities?.ctrlAltDel} toMac={s.capabilities?.mac}
          cmdAsCtrl={cmdAsCtrl} onCmdAsCtrl={isMac ? keepCmdAsCtrl : undefined}
          ownPointer={ownPointer.on} onOwnPointer={pointerOffered ? ownPointer.set : undefined}
          onKeys={(combo) => { sendKeyCombo(combo, link.sendInput); viewerRef.current?.focus(); }}
          canFiles={s.capabilities?.file_transfer} filesOpen={panel === 'files'} onFiles={() => togglePanel('files')}
          canClipboard={clipboardOn} clipboardOpen={panel === 'clipboard'} clipboardPending={clipboard.pendingWrite}
          onClipboard={() => togglePanel('clipboard')}
          canAudio={audioOn} audioMuted={audioMuted} audioBlocked={audioBlocked} onAudio={toggleAudio}
          isFullscreen={full.on} onFullscreen={full.toggle}
          onDisconnect={end}
        />
      )}
      <div data-testid="viewer-stage" style={{ flex: 1, position: 'relative', minHeight: 0, minWidth: 0, overflow: 'hidden', background: '#000' }}>
        {terminal
          ? (s.capabilities?.terminal === false
              // A terminal session with the terminal denied has nothing to
              // show: the agent refuses the channel, so TerminalView would sit
              // empty forever with no explanation. Say what happened instead.
              ? (
                <div style={{
                  height: '100%', display: 'flex', flexDirection: 'column',
                  alignItems: 'center', justifyContent: 'center', gap: 10,
                  padding: 24, textAlign: 'center', background: 'var(--bg-base)',
                }}>
                  <div style={{ fontSize: 15, color: 'var(--text-1)' }}>{t('viewer:terminal.disabledTitle')}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-2)', maxWidth: 420 }}>{t('viewer:terminal.disabledBody')}</div>
                </div>
              )
              : <TerminalView channel={link.getTerminalChannel()} />)
          : (
            <Viewer
              ref={viewerRef}
              stream={link.stream}
              connected={connected}
              isViewOnly={viewOnly}
              cursor={showCursor ? link.cursor : null}
              ownPointer={ownPointer.on}
              onMouseAway={ownPointer.on ? () => link.sendInput({ type: 'pointer_left' }) : undefined}
              onMouseMove={(x, y) => link.sendInput({ type: 'mouse_move', x, y })}
              onMouseDown={b => link.sendInput({ type: 'mouse_down', button: b })}
              onMouseUp={b => link.sendInput({ type: 'mouse_up', button: b })}
              onKeyDown={(key, code) => link.sendInput({ type: 'key_down', key, code })}
              onKeyUp={(key, code) => link.sendInput({ type: 'key_up', key, code })}
              toMac={s.capabilities?.mac} cmdAsCtrl={cmdAsCtrl}
              onScroll={(dx, dy) => link.sendInput({ type: 'scroll', delta_x: dx, delta_y: dy })}
              onBeforePaste={clipboardOn ? clipboard.beforePaste : undefined}
              onUserGesture={clipboardOn ? clipboard.flushPending : undefined}
            />
          )}
        {keepNumbers && connected && !terminal && <StatsOverlay stats={stats} targetKbps={s.quality.bitrate_kbps} t={t} corner="bottom-left" />}
        {clipboardOn && panel === 'clipboard' && (
          <ClipboardPanel
            sync={clipboard}
            t={t}
            onClose={closePanel}
            canReadOnRequest={typeof navigator.clipboard?.readText === 'function'}
            style={{ position: 'absolute', top: 12, right: 12 }}
          />
        )}
        {connected && panel === 'files' && (
          <FilesPanel name={name} transfer={transfer} onSendFile={f => { void sendFile(f); }} onClose={closePanel} />
        )}
        {full.on && (
          <FullscreenPill t={t} name={name} barOpen={full.barOpen} onBar={full.toggleBar} onLeave={full.toggle} />
        )}
        {!connected && (
          <SessionNotice
            t={t} name={name} waiting={s.waiting} takenBy={s.takenBy} idledOut={s.idledOut}
            kind={over ?? (s.gaveUp ? 'gaveUp' : 'lost')}
            onAgain={over ? s.connect : s.retry}
            onClose={end}
          />
        )}
        <audio ref={audioRef} data-role="remote-audio" style={{ display: 'none' }} />
      </div>
    </div>
  );
}
