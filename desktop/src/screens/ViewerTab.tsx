import { useState, useCallback, useRef, useEffect } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useSignaling } from '../hooks/useSignaling';
import { useWebRTC } from '../hooks/useWebRTC';
import { ViewerToolbar } from '../components/ViewerToolbar';
import { FileTransferModal } from '../components/FileTransferModal';
import { useStats } from '../hooks/useStats';
import { DisplaySelector, PRESETS, StatsOverlay, WheelSteps, normToPx, pxToNorm, viewerErrorKey, type QualitySettings } from '@pd/viewer';
import { isTouchDevice, useTouchInput } from '../hooks/useTouchInput';
import type { Session, SessionState } from '../types';
import type { SignalingMessage } from '../types/messages';
import { useAuth } from '../auth/AuthContext';
import { sessionFlexDirection, toToolbarPosition } from '../lib/toolbarPosition';
import { ClipboardPanel, KeyGate, isPasteShortcut, useClipboardSync } from '@pd/clipboard';
import { desktopClipboard } from '../lib/desktopClipboard';
import { useRemoteAudio } from '@pd/audio';

const fmt = (id: string) => id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');

async function computeHmacKey(password: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('peerdesk-v1'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(password));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function computeResponse(nonce: string, hmacKey: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(hmacKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(nonce));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

interface Props {
  session: Session;
  signalingUrl: string;
  onStateChange: (id: string, state: SessionState, error?: string) => void;
  onClose: () => void;
  /** AppSettings.toolbar_position, as stored; anything unknown reads as 'top'. */
  toolbarPosition?: string;
}

export function ViewerTab({ session, signalingUrl, onStateChange, onClose, toolbarPosition }: Props) {
  const { t } = useTranslation(['viewer', 'common']);
  const { user, accessToken, ensureFreshToken, connectTicket } = useAuth();
  // Read at send time (the challenge arrives later, via a stored callback), and
  // only when actually signed in: `accessToken` can be set while `user` is
  // still null, e.g. when a restore could not reach the server.
  const identifyRef = useRef<() => Promise<string | null>>(async () => null);
  identifyRef.current = user && accessToken ? ensureFreshToken : async () => null;
  const connectTicketRef = useRef(connectTicket);
  connectTicketRef.current = connectTicket;
  const [password, setPassword] = useState('');
  const [viewState, setViewState] = useState<'connecting' | 'pending_approval' | 'negotiating' | 'connected' | 'error'>('connecting');
  const [errMsg, setErrMsg] = useState('');
  const [showFiles, setShowFiles] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showCursor, setShowCursor] = useState(true);
  const [targetKbps, setTargetKbps] = useState(PRESETS.balanced.bitrate_kbps);
  const [displays, setDisplays] = useState<Array<{ index: number; width: number; height: number; is_primary: boolean }>>([]);
  const [currentDisplay, setCurrentDisplay] = useState(0);
  const [capabilities, setCapabilities] = useState<
    { input: boolean; file_transfer: boolean; terminal: boolean; clipboard: boolean; audio: boolean } | null
  >(null);
  const [showClipboard, setShowClipboard] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  // The whole session (toolbar + remote screen): what fullscreen covers.
  const sessionRef = useRef<HTMLDivElement>(null);
  const sendRef = useRef<((m: SignalingMessage) => void) | null>(null);
  const iceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clipboardReceiveRef = useRef<((raw: unknown) => void) | null>(null);
  const keyGate = useRef(new KeyGate()).current;
  const wheel = useRef(new WheelSteps()).current;

  const webrtc = useWebRTC(
    useCallback((m: SignalingMessage) => { sendRef.current?.(m); }, []),
    useCallback((raw: unknown) => { clipboardReceiveRef.current?.(raw); }, []),
  );

  // Two-way clipboard sync through the system clipboard (no focus or prompt
  // needed), only where the host announced it: an agent older than the
  // feature never sends `clipboard`, and never synced. A write that still
  // fails (Android's webview fallback) leaves the host text pending, shown on
  // the toolbar button, instead of a toast per remote copy.
  const clipboardOn = viewState === 'connected' && capabilities?.clipboard === true;
  const clipboard = useClipboardSync({
    enabled: clipboardOn,
    send: webrtc.sendClipboard,
    local: desktopClipboard,
    pollMs: 1000,
  });
  clipboardReceiveRef.current = clipboard.receive;

  // The host's sound, when it announced audio. Hosts that keep it off, and
  // agents older than the feature, send no `audio` and no track.
  const audioOn = viewState === 'connected' && capabilities?.audio === true;
  const audio = useRemoteAudio({ enabled: audioOn, stream: webrtc.audioStream });

  const liveStats = useStats(webrtc.getPc, showStats);

  const { send } = useSignaling(signalingUrl, useCallback(async (msg: SignalingMessage) => {
    if (msg.type === 'joined') {
      setViewState('negotiating');
      await webrtc.startOffer();
      webrtc.setQuality(PRESETS.balanced);
    } else if (msg.type === 'challenge') {
      const nonce = msg.nonce;
      // The token is fetched alongside the HMAC, not after it: a refresh may
      // be needed (the token can have expired while the machine slept) and
      // the nonce is only good for 60s. ensureFreshToken never rejects and is
      // time-bounded, so a failed refresh just means an anonymous connect.
      // The connect ticket (team access) needs that token, so it follows it;
      // it is time-bounded and never rejects either. A fresh one per attempt:
      // signaling accepts each ticket once.
      Promise.all([
        computeHmacKey(password).then(hmacKey => computeResponse(nonce, hmacKey)),
        identifyRef.current().then(async token => ({
          token,
          ticket: await connectTicketRef.current(token, session.id),
        })),
      ]).then(([response, { token, ticket }]) => {
        // Keys absent (not undefined) when there is nothing to send: identical
        // to the message an older client sends.
        sendRef.current?.({
          type: 'auth_response', peer_id: session.id, response,
          ...(token ? { token } : {}),
          ...(ticket ? { ticket } : {}),
        });
      }).catch(() => {
        setErrMsg(t('viewer:errors.crypto'));
        setViewState('error');
        onStateChange(session.id, 'error', t('viewer:errors.crypto'));
      });
    } else if (msg.type === 'answer') {
      await webrtc.handleAnswer(msg.sdp);
    } else if (msg.type === 'ice_candidate') {
      await webrtc.handleIceCandidate(msg.candidate);
    } else if (msg.type === 'error') {
      if (iceTimeoutRef.current) clearTimeout(iceTimeoutRef.current);
      const m = t(viewerErrorKey(String(msg.code ?? '')), { code: msg.code });
      setErrMsg(m);
      setViewState('error');
      onStateChange(session.id, 'error', m);
    } else if (msg.type === 'denied') {
      if (iceTimeoutRef.current) clearTimeout(iceTimeoutRef.current);
      const m = msg.reason || t('viewer:errors.connectionDenied');
      setErrMsg(m);
      setViewState('error');
      onStateChange(session.id, 'error', m);
      setCapabilities(null);
    } else if (msg.type === 'display_list') {
      setDisplays(msg.displays);
    } else if (msg.type === 'agent_disconnected') {
      if (iceTimeoutRef.current) clearTimeout(iceTimeoutRef.current);
      webrtc.disconnect();
      onStateChange(session.id, 'error', t('viewer:errors.remoteDisconnected'));
      onClose();
      setCapabilities(null);
    } else if (msg.type === 'session_taken_over') {
      // Another viewer was approved on this host; signaling has already
      // dropped this one, so the stream is dead. Say so instead of freezing.
      if (iceTimeoutRef.current) clearTimeout(iceTimeoutRef.current);
      webrtc.disconnect();
      const m = msg.by_name
        ? t('viewer:errors.takenOverBy', { name: msg.by_name })
        : t('viewer:errors.takenOver');
      setErrMsg(m);
      setViewState('error');
      onStateChange(session.id, 'error', m);
      setCapabilities(null);
    } else if (msg.type === 'capabilities') {
      setCapabilities({ input: msg.input, file_transfer: msg.file_transfer, terminal: msg.terminal, clipboard: msg.clipboard === true, audio: msg.audio === true });
    }
  }, [webrtc, session.id, onStateChange, onClose, password, t]),
  useCallback(() => {
    // WebSocket failed to open / closed abnormally — don't hang on "Establishing connection".
    setViewState(prev => {
      if (prev === 'connected') return prev;
      const m = t('viewer:errors.signalingUnreachable');
      setErrMsg(m);
      onStateChange(session.id, 'error', m);
      return 'error';
    });
  }, [session.id, onStateChange, t]));

  sendRef.current = send;

  useEffect(() => () => { webrtc.disconnect(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The stream arriving IS the connection succeeding, and saying so must not
  // depend on the <video> element: that element only renders once viewState is
  // 'connected', so requiring it here left the two waiting on each other --
  // the viewer sat on "Establishing connection..." until the 15s ICE timeout
  // turned a working session into "Could not reach remote machine".
  useEffect(() => {
    if (!webrtc.stream) return;
    if (iceTimeoutRef.current) clearTimeout(iceTimeoutRef.current);
    setViewState('connected');
    onStateChange(session.id, 'connected');
  }, [webrtc.stream]); // eslint-disable-line react-hooks/exhaustive-deps

  // ...and attach the stream once the element the effect above caused to
  // render actually exists.
  useEffect(() => {
    if (viewState !== 'connected' || !webrtc.stream || !videoRef.current) return;
    videoRef.current.srcObject = webrtc.stream;
    // Silent: autoplay rejection is normal browser policy (e.g. no user
    // gesture yet); the video plays once the user interacts with the tab.
    videoRef.current.play().catch(() => {});
    videoRef.current.focus();
  }, [viewState, webrtc.stream]);

  useEffect(() => {
    if (viewState !== 'negotiating') return;
    iceTimeoutRef.current = setTimeout(() => {
      const m = t('viewer:errors.remoteUnreachable');
      setErrMsg(m);
      setViewState('error');
      onStateChange(session.id, 'error', m);
      webrtc.disconnect();
    }, 15000);
    return () => { if (iceTimeoutRef.current) clearTimeout(iceTimeoutRef.current); };
  }, [viewState]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleJoin = () => {
    setViewState('pending_approval');
    onStateChange(session.id, 'negotiating');
    setCapabilities(null);
    send({ type: 'request_challenge', peer_id: session.id });
  };

  const handleDisconnect = () => {
    webrtc.disconnect();
    onClose();
    setCapabilities(null);
  };

  useEffect(() => {
    const onFs = () => setIsFullscreen(!!document.fullscreenElement && document.fullscreenElement === sessionRef.current);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const handleFullscreen = () => {
    // Silent both ways: fullscreen enter/exit rejections are normal OS/browser
    // behavior (e.g. permission policy, already in the requested state) and
    // the toolbar button reflects the real state either way.
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      // The whole session, not the <video>: a fullscreen video element gets
      // the webview's native media controls, which swallow clicks meant for
      // the remote machine. Including the toolbar keeps its controls (and the
      // way out of fullscreen) reachable on whichever edge it is docked to,
      // the same as the web viewer, whose fullscreen target holds its controls.
      sessionRef.current?.requestFullscreen().catch(() => {});
    }
  };

  const handleDisplaySwitch = (index: number) => {
    setCurrentDisplay(index);
    sendRef.current?.({ type: 'switch_display', index });
  };

  const center: CSSProperties = { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-base)' };
  const card: CSSProperties = { background: 'var(--bg-surface)', border: '1px solid var(--border-dim)', borderRadius: 10, padding: 28, width: 280 };
  const inp: CSSProperties = { width: '100%', background: 'var(--bg-hover)', border: '1px solid var(--border-dim)', borderRadius: 6, padding: '9px 12px', fontSize: 12, color: 'var(--text-1)', marginBottom: 10, boxSizing: 'border-box', outline: 'none' };
  const btnPrimary: CSSProperties = { width: '100%', background: 'var(--accent)', color: 'var(--accent-ink)', border: 'none', borderRadius: 6, padding: 9, fontSize: 13, fontWeight: 700, cursor: 'pointer', marginBottom: 8 };
  const btnGhost: CSSProperties = { width: '100%', background: 'none', border: 'none', color: 'var(--text-3)', fontSize: 12, cursor: 'pointer', padding: 4 };

  // Phones and tablets (the Android build): fingers on the remote screen and
  // the on-screen keyboard behind a toolbar button. Above the early returns
  // below, as every hook must be; same input reading as canInput further down.
  const touch = useTouchInput(videoRef, capabilities?.input !== false, webrtc.sendInput);

  if (viewState === 'connecting') {
    return (
      <div style={center}>
        <div style={card}>
          <div style={{ fontSize: 9, color: 'var(--text-3)', letterSpacing: 2, fontWeight: 700, marginBottom: 16, textTransform: 'uppercase' }}>{t('viewer:connecting.eyebrow')}</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--accent)', letterSpacing: 4, fontFamily: 'monospace', marginBottom: 16 }}>{fmt(session.id)}</div>
          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && password && handleJoin()}
            placeholder={t('viewer:connecting.passwordPlaceholder')}
            autoFocus
            style={inp}
          />
          <button onClick={handleJoin} disabled={!password} style={{ ...btnPrimary, opacity: !password ? 0.5 : 1 }}>
            {t('viewer:connecting.connect')}
          </button>
          <button onClick={onClose} style={btnGhost}>{t('common:cancel')}</button>
        </div>
      </div>
    );
  }

  if (viewState === 'pending_approval' || viewState === 'negotiating') {
    return (
      <div style={center}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ width: 12, height: 12, borderRadius: '50%', background: 'var(--accent)', margin: '0 auto 16px', animation: 'pulsedot 1s infinite' }} />
          <div style={{ color: 'var(--text-2)', fontSize: 13 }}>{t('viewer:negotiating.establishing')}</div>
          <button onClick={() => { webrtc.disconnect(); onClose(); }} style={{ ...btnGhost, marginTop: 16 }}>{t('common:cancel')}</button>
        </div>
        <style>{`@keyframes pulsedot{0%,100%{opacity:1}50%{opacity:.3}}`}</style>
      </div>
    );
  }

  if (viewState === 'error') {
    return (
      <div style={center}>
        <div style={{ ...card, border: '1px solid var(--red)', background: 'var(--red-bg)', textAlign: 'center' }}>
          <div style={{ color: 'var(--red)', fontSize: 13, marginBottom: 16 }}>{errMsg}</div>
          <button onClick={() => { setViewState('connecting'); setErrMsg(''); }} style={{ ...btnPrimary, width: 'auto', padding: '8px 20px', marginRight: 8 }}>
            {t('viewer:error.retry')}
          </button>
          <button onClick={onClose} style={{ background: 'none', border: '1px solid var(--border-dim)', color: 'var(--text-2)', borderRadius: 6, padding: '8px 20px', fontSize: 12, cursor: 'pointer' }}>
            {t('viewer:error.close')}
          </button>
        </div>
      </div>
    );
  }

  // The agent drops every input event when the host denied it, so stop sending
  // them and stop drawing the crosshair that promises they land. `undefined`
  // (an agent older than this feature) still injects input, so silence is not
  // denial. Same reading, same behaviour as the web viewer.
  const canInput = capabilities?.input !== false;
  const position = toToolbarPosition(toolbarPosition);
  const showKeyboardButton = canInput && isTouchDevice();

  return (
    <div
      ref={sessionRef}
      data-testid="viewer-session"
      // The toolbar is docked beside the remote screen, never over it, so
      // the stage keeps every pixel and mouse mapping stays exact.
      style={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: sessionFlexDirection(position), background: '#000', position: 'relative' }}
    >
      <ViewerToolbar
        peerId={session.id}
        onFullscreen={handleFullscreen}
        onFiles={() => setShowFiles(true)}
        onQualityChange={(q: QualitySettings) => { webrtc.setQuality(q); setTargetKbps(q.bitrate_kbps); }}
        showStats={showStats}
        onToggleStats={() => setShowStats((s) => !s)}
        showCursor={showCursor}
        onToggleCursor={() => setShowCursor((s) => !s)}
        onDisconnect={handleDisconnect}
        canFileTransfer={capabilities?.file_transfer}
        canInput={capabilities?.input}
        position={position}
        isFullscreen={isFullscreen}
        canClipboard={clipboardOn}
        onClipboard={() => setShowClipboard(v => !v)}
        clipboardOpen={showClipboard}
        clipboardPending={clipboard.pendingWrite}
        canAudio={audioOn}
        audioMuted={audio.muted}
        audioBlocked={audio.blocked}
        onToggleAudio={audio.toggle}
        onKeyboard={showKeyboardButton ? touch.toggleKeyboard : undefined}
        keyboardOpen={touch.keyboardOpen}
      />
      {/* Off-screen field the phone's keyboard types into; see useTouchInput. */}
      <textarea
        {...touch.keyboardField}
        aria-hidden="true"
        tabIndex={-1}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        style={{ position: 'fixed', left: 0, bottom: 0, width: 1, height: 1, opacity: 0, border: 0, padding: 0, resize: 'none', pointerEvents: 'none' }}
      />
      <div data-testid="viewer-stage" style={{ flex: 1, position: 'relative', minHeight: 0, minWidth: 0, overflow: 'hidden', background: '#000' }}>
        <DisplaySelector displays={displays} current={currentDisplay} onChange={handleDisplaySwitch} t={t} />
        <video
          ref={videoRef}
          autoPlay
          muted
          tabIndex={0}
          // Pinned to the stage. As a flex item with width:100% its minimum
          // height came from the frame's aspect ratio, so a 4:3 screen grew
          // taller than the window and lost its bottom rows.
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', display: 'block', cursor: canInput ? 'crosshair' : 'default', outline: 'none', touchAction: 'none' }}
          {...touch.touchHandlers}
          onMouseMove={e => {
            if (!canInput) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const n = pxToNorm(e.clientX - rect.left, e.clientY - rect.top, rect,
              videoRef.current?.videoWidth ?? 0, videoRef.current?.videoHeight ?? 0);
            if (n) webrtc.sendInput({ type: 'mouse_move', x: n.x, y: n.y });
          }}
          onMouseDown={e => { if (clipboardOn) clipboard.flushPending(); if (!canInput) return; e.preventDefault(); e.currentTarget.focus(); webrtc.sendInput({ type: 'mouse_down', button: e.button }); }}
          onMouseUp={e => { if (!canInput) return; e.preventDefault(); webrtc.sendInput({ type: 'mouse_up', button: e.button }); }}
          onContextMenu={e => e.preventDefault()}
          onKeyDown={e => {
            if (!canInput) return;
            e.preventDefault();
            const ev = { type: 'key_down', key: e.key, code: e.code };
            // A paste waits until the local clipboard has reached the host.
            if (clipboardOn && isPasteShortcut(e)) keyGate.hold(clipboard.beforePaste(), () => webrtc.sendInput(ev));
            else keyGate.run(() => webrtc.sendInput(ev));
          }}
          onKeyUp={e => {
            if (!canInput) return;
            e.preventDefault();
            const ev = { type: 'key_up', key: e.key, code: e.code };
            keyGate.run(() => webrtc.sendInput(ev));
          }}
          onWheel={e => { if (!canInput) return; e.preventDefault(); const s = wheel.push(e.deltaX, e.deltaY, e.deltaMode); if (s) webrtc.sendInput({ type: 'scroll', delta_x: s.dx, delta_y: s.dy }); }}
        />
        {showCursor && webrtc.cursor && videoRef.current && (() => {
          const r = videoRef.current.getBoundingClientRect();
          const cr = videoRef.current.parentElement?.getBoundingClientRect();
          const p = normToPx(webrtc.cursor.x, webrtc.cursor.y, { width: r.width, height: r.height },
            videoRef.current.videoWidth, videoRef.current.videoHeight);
          return p ? (
            <svg width="20" height="20" viewBox="0 0 24 24" style={{ position: 'absolute',
              left: (r.left - (cr?.left ?? r.left)) + p.left, top: (r.top - (cr?.top ?? r.top)) + p.top,
              pointerEvents: 'none', zIndex: 6,
              filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.7))' }}>
              <path d="M3 2 L3 20 L8 15 L11 21 L14 20 L11 14 L18 14 Z" fill="#fff" stroke="#000" strokeWidth="1.5" />
            </svg>
          ) : null;
        })()}
        {/* In the stage, so it can never cover the docked toolbar. */}
        {showStats && <StatsOverlay stats={liveStats} targetKbps={targetKbps} t={t} corner={displays.length > 1 ? 'top-right' : 'top-left'} />}
        {clipboardOn && showClipboard && (
          <ClipboardPanel
            sync={clipboard}
            t={t}
            onClose={() => setShowClipboard(false)}
            // The backend reads the system clipboard; on Android the webview
            // may, behind its own confirmation.
            canReadOnRequest={clipboard.access === 'granted' || typeof navigator.clipboard?.readText === 'function'}
            style={{ position: 'absolute', top: 12, right: 12 }}
          />
        )}
        {/* The host's sound; never shown, the toolbar holds its control. */}
        <audio ref={audio.ref} data-role="remote-audio" style={{ display: 'none' }} />
      </div>
      {showFiles && <FileTransferModal ftChannel={webrtc.getFtChannel()} onClose={() => setShowFiles(false)} />}
    </div>
  );
}
