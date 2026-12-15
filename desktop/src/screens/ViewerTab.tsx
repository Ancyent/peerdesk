import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { useNotify } from '@pd/ui';
import { useRemoteAudio } from '@pd/audio';
import { ClipboardPanel, useClipboardSync } from '@pd/clipboard';
import {
  ConnectSheet, FullscreenPill, RemotePointer, SessionBar, SessionNotice, StatsOverlay, TerminalStage,
  formatAgo, formatPeerId, normToPx, pxToNorm, sendKeyCombo, sessionFlexDirection, toToolbarPosition,
  useLastPicture, useOwnPointer, useRemoteKeys, useSavedPassword, useSessionFullscreen, useStats, useViewerSession, useWheel, type SendFn, type SessionBarProps, type SessionPhase,
} from '@pd/viewer';
import { TitleFrame } from '../components/TitleBar';
import { MAC_BUTTONS, useMacButtons } from '../components/macButtons';
import { FileTransferModal } from '../components/FileTransferModal';
import { isTouchDevice, useTouchInput } from '../hooks/useTouchInput';
import { canHost, isMac } from '../lib/platform';
import { useBack } from '../phone/back';
import { PhoneBar } from '../phone/PhoneBar';
import { TouchHint } from '../phone/TouchHint';
import type { Session, SessionState } from '../types';
import { useAuth } from '../auth/AuthContext';
import { challengeResponse } from '../lib/challenge';
import { desktopClipboard } from '../lib/desktopClipboard';
import { useMachineList } from '../machines/MachinesContext';
import { DEFAULT_PREFS, type SessionPrefs } from '../sessions/prefs';
import { useOriginalSize } from '../sessions/useOriginalSize';

interface Props {
  session: Session;
  signalingUrl: string;
  onStateChange: (id: string, state: SessionState, error?: string) => void;
  onClose: () => void;
  /** On a phone: to the list, with the session still running. */
  onBack?: () => void;
  /** False for one that goes on behind a phone's list. */
  inFront?: boolean;
  /** Sign in as someone else, when this account may not connect. */
  onOtherAccount?: () => void;
  /** AppSettings.toolbar_position, as stored; anything unknown reads as 'top'. */
  toolbarPosition?: string;
  prefs?: SessionPrefs;
  /** Full screen without a click, for a session with a window of its own. */
  coverScreen?: (on: boolean) => Promise<void>;
  /** The session has a window of its own, and these are that window's buttons:
   *  they go on the session bar, or on a title bar when it has no room. */
  windowControls?: ReactNode;
  /** Filled with what ends the session, for a window about to close. */
  hangUpRef?: { current: (() => void) | null };
}

const STATES: Record<SessionPhase, SessionState> = {
  idle: 'connecting', asking: 'negotiating', opening: 'negotiating', connected: 'connected',
  // Still someone's session: they must not be signed out for being idle. Once
  // it gave up nobody is working in it; see below.
  lost: 'connected',
  taken: 'error', ended: 'error', failed: 'error',
};

/** What the pointer is measured against: stretched, the picture has the shape
 *  of its box. */
const pictureShape = (v: HTMLVideoElement, box: DOMRect, stretched: boolean) =>
  stretched ? { width: box.width, height: box.height } : { width: v.videoWidth, height: v.videoHeight };

export function ViewerTab({ session, signalingUrl, onStateChange, onClose, onBack = onClose, inFront = true, onOtherAccount, toolbarPosition, prefs = DEFAULT_PREFS, coverScreen, windowControls, hangUpRef }: Props) {
  const { t, i18n } = useTranslation(['viewer', 'common']);
  const { notify } = useNotify();
  const { user, accessToken, ensureFreshToken, connectTicket } = useAuth();
  const list = useMachineList();
  const machine = list.machines.find(m => m.peer_id === session.id) ?? null;
  const name = machine?.name ?? formatPeerId(session.id);

  const password = useSavedPassword({
    userId: user?.id ?? null, machine,
    fetchPassword: list.savedPassword, save: list.savePassword, forget: list.forgetPassword,
    onSaveFailed: () => notify.error(t('viewer:sheet.saveFailed')),
  });

  const clipboardReceiveRef = useRef<((raw: unknown) => void) | null>(null);

  /** Who is asking, if anyone is signed in. `accessToken` can be set while
   *  `user` is still null, when a restore could not reach the server. Neither
   *  call rejects and both are time-bounded: the server's challenge is only
   *  good for 60 s, and a failure just means connecting anonymously. */
  const identify = async () => {
    const token = user && accessToken ? await ensureFreshToken() : null;
    // A fresh ticket each time: the server accepts each one once.
    return { token, ticket: await connectTicket(token, session.id) };
  };

  const s = useViewerSession({
    url: signalingUrl,
    // As the signed-in person, else with the key this machine was set up with,
    // if it has one: the service keeps its own, and phones have none.
    iceServers: async () => {
      const own = user ? await list.iceServers().catch(() => null) : null;
      return own ?? invoke<RTCIceServer[]>('get_turn_credentials');
    },
    onClipboard: raw => clipboardReceiveRef.current?.(raw),
    canAsk: password.ready,
    ask: send => send({ type: 'request_challenge', peer_id: session.id }),
    answerChallenge: async (nonce: string, send: SendFn) => {
      const [response, { token, ticket }] = await Promise.all([
        challengeResponse(nonce, password.current()), identify(),
      ]);
      // Keys absent (not undefined) when there is nothing to send: identical
      // to the message an older client sends.
      send({
        type: 'auth_response', peer_id: session.id, response,
        ...(token ? { token } : {}),
        ...(ticket ? { ticket } : {}),
      });
    },
    startQuality: prefs.quality,
    videoFormat: () => prefs.videoFormat,
    onLosing: () => last.hold(),
    onJoined: password.accepted,
    onFailed: f => password.failed(f.kind === 'wrongPassword'),
  });
  const { phase, link } = s;
  const connected = phase === 'connected';
  // A host without a screen (a server, a container) gives a shell instead of
  // a picture: everything that belongs to the picture stays out of the way.
  const terminal = s.mode === 'terminal';
  const videoRef = useRef<HTMLVideoElement>(null);
  const stretched = prefs.viewMode === 'stretch';
  // No scrolling to it: the part of a larger picture someone looks at stays.
  const focusScreen = () => videoRef.current?.focus({ preventScroll: true });
  const last = useLastPicture(() => videoRef.current, connected, stretched ? 'fill' : 'contain');

  // With a password typed before, or a saved one, there is nothing to ask:
  // start at once.
  useEffect(() => {
    const { start } = session;
    if (!start) { void password.useSaved(s.connect); return; }
    password.useTyped(start.password, start.remember);
    s.connect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The account changed. A request or a wait that used its saved password ends:
  // whoever is here now types one. A session that is up goes on. Signed in as
  // someone else after "no access", a typed password is tried again as them.
  const askedAs = useRef(user?.id);
  useEffect(() => {
    if (askedAs.current === user?.id) return;
    askedAs.current = user?.id;
    if (!password.ready()) {
      if (phase !== 'connected' && phase !== 'idle') s.stop();
    } else if (user && phase === 'failed' && s.failure?.kind === 'noAccess') s.connect();
  }, [user, phase, s.failure, s.connect, s.stop, password.ready]);

  const sessionState = s.gaveUp ? 'error' : STATES[phase];
  useEffect(() => { onStateChange(session.id, sessionState); }, [session.id, sessionState, onStateChange]);

  const [showFiles, setShowFiles] = useState(false);
  const [showClipboard, setShowClipboard] = useState(false);
  const [keepNumbers, setKeepNumbers] = useState(false);
  const [showCursor, setShowCursor] = useState(false);
  const [watchOnly, setWatchOnly] = useState(false);
  const [cmdAsCtrl, setCmdAsCtrl] = useState(prefs.cmdAsCtrl);
  // The whole session (bar + remote screen): what fullscreen covers.
  const sessionRef = useRef<HTMLDivElement>(null);
  // The whole session, not the <video>: a fullscreen video element gets the
  // webview's native media controls, which swallow clicks meant for the
  // remote machine, and leaves no way back to the bar.
  // On a Mac the window covers the screen instead: its web view gives the page
  // full screen too, but takes Esc, meant for the other machine, to leave it.
  const full = useSessionFullscreen(sessionRef, focusScreen, coverScreen, !canHost || isMac);
  // There the green button can also end it, without asking the page.
  const macButtons = useMacButtons();
  const hadButtons = useRef(macButtons);
  useEffect(() => {
    const back = macButtons && !hadButtons.current;
    hadButtons.current = macButtons;
    if (back) full.leave();
  }, [macButtons, full.leave]);

  // Two-way clipboard sync through the system clipboard (no focus or prompt
  // needed), only where the host announced it: an agent older than the
  // feature never sends `clipboard`, and never synced. A write that still
  // fails (Android's webview fallback) leaves the host text pending, shown on
  // the bar's button, instead of a toast per remote copy.
  const clipboardOn = connected && !terminal && prefs.clipboard && s.capabilities?.clipboard === true;
  const clipboard = useClipboardSync({ enabled: clipboardOn, paused: !inFront, send: link.sendClipboard, local: desktopClipboard, pollMs: 1000 });
  clipboardReceiveRef.current = clipboard.receive;

  // The host's sound, when it announced audio. Hosts that keep it off, and
  // agents older than the feature, send no `audio` and no track.
  const audioOn = connected && !terminal && s.capabilities?.audio === true;
  const audio = useRemoteAudio({ enabled: audioOn, stream: link.audioStream, startMuted: !prefs.sound });

  const stats = useStats(link.getPc, connected);

  // The agent drops every input event when the host denied it, so stop sending
  // them and stop drawing the crosshair that promises they land. `undefined`
  // (an agent older than this feature) still injects input, so silence is not
  // denial. Same reading, same behaviour as the web viewer.
  const canInput = connected && !terminal && s.capabilities?.input !== false && !watchOnly;

  // A finger is no pointer: on a phone the remote one is the only one there is.
  const pointerOffered = !terminal && !isTouchDevice() && s.capabilities?.ownPointer === true;
  const ownPointer = useOwnPointer({ peerId: session.id, offered: pointerOffered, connected, watching: watchOnly, tell: link.setOwnPointer });
  const pointerAway = () => { if (canInput && ownPointer.on) link.sendInput({ type: 'pointer_left' }); };

  const keys = useRemoteKeys({
    enabled: canInput, send: link.sendInput, toMac: s.capabilities?.mac === true, cmdAsCtrl,
    beforePaste: clipboardOn ? clipboard.beforePaste : undefined,
  });

  // Phones and tablets (the Android build): fingers on the remote screen and
  // the on-screen keyboard behind a button of the bar.
  const touch = useTouchInput(videoRef, canInput && inFront, link.sendInput, stretched);
  useWheel(() => videoRef.current, canInput, (dx, dy) => link.sendInput({ type: 'scroll', delta_x: dx, delta_y: dy }));

  useBack(full.on, full.leave);
  useBack(showClipboard, () => setShowClipboard(false));
  // Left for the list: what was open here would take the Back meant for it.
  useEffect(() => {
    if (inFront) return;
    full.leave();
    setShowClipboard(false);
  }, [inFront, full.leave]);
  // Another screen is another picture.
  useEffect(() => touch.resetZoom(), [s.display, touch.resetZoom]);

  const over = phase === 'taken' || phase === 'ended' ? phase : null;
  const inSession = connected || phase === 'lost' || over !== null;
  useEffect(() => {
    const video = videoRef.current;
    if (!inSession || !video || !link.stream) return;
    video.srcObject = link.stream;
    // Silent: autoplay rejection is normal browser policy (e.g. no user
    // gesture yet); the video plays once the user interacts with the tab.
    video.play().catch(() => {});
  }, [inSession, link.stream]);

  // Typing goes to the remote screen from the moment it is there, again after
  // it came back. A shell takes it by itself.
  useEffect(() => { if (connected && !terminal) focusScreen(); }, [connected, terminal]);

  const original = useOriginalSize(videoRef, inSession && prefs.viewMode === 'original', link.stream, s.displays.find(d => d.index === s.display));

  // Once: whoever leaves full screen does not want it back after a lost link.
  const opened = useRef(false);
  useEffect(() => {
    if (connected && !opened.current) {
      opened.current = true;
      if (prefs.fullScreen) full.enter();
    }
    if (!inSession) full.leave();
  }, [connected, inSession, prefs.fullScreen, full.enter, full.leave]);

  const hangUp = () => { password.cancel(); s.stop(); };
  const end = () => { hangUp(); onClose(); };
  useEffect(() => { if (hangUpRef) hangUpRef.current = hangUp; });
  const title = windowControls && <TitleFrame><span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 600 }}>{name}</span></TitleFrame>;

  if (!inSession) {
    const sheet = (
      <ConnectSheet
        t={t} name={name}
        phase={password.fetching ? 'asking' : phase}
        waiting={s.waiting} failure={s.failure}
        usingSaved={password.fetching || password.usingSaved}
        savedRefused={password.refused}
        canRemember={user !== null && machine !== null}
        lastSeen={machine?.last_seen_at && !machine.is_online ? formatAgo(machine.last_seen_at, i18n.language) : null}
        onConnect={(typed, remember) => { password.useTyped(typed, remember); s.connect(); }}
        onAgain={s.connect}
        onClose={end}
        onOtherAccount={onOtherAccount}
      />
    );
    return title ? <>{title}<div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>{sheet}</div></> : sheet;
  }

  const position = toToolbarPosition(toolbarPosition);
  const showBar = !full.on || full.barOpen;
  const onBar = position === 'top';
  const bar: SessionBarProps = {
    t, name, position, stats, terminal,
    link: connected ? 'up' : phase === 'lost' && !s.gaveUp ? 'trying' : 'ended',
    displays: s.displays, display: s.display, displaysHeld: !s.serverLink,
    onDisplay: (i) => { s.switchDisplay(i); focusScreen(); },
    quality: s.quality, onQuality: s.setQuality,
    showCursor, onShowCursor: setShowCursor,
    keepNumbers, onKeepNumbers: setKeepNumbers,
    canInput: s.capabilities?.input, watchOnly, onWatchOnly: setWatchOnly,
    canCtrlAltDel: s.capabilities?.ctrlAltDel, toMac: s.capabilities?.mac,
    cmdAsCtrl, onCmdAsCtrl: isMac ? setCmdAsCtrl : undefined,
    ownPointer: ownPointer.on, onOwnPointer: pointerOffered ? ownPointer.set : undefined,
    onKeys: (combo) => { sendKeyCombo(combo, link.sendInput); focusScreen(); },
    onKeyboard: isTouchDevice() && !terminal ? touch.toggleKeyboard : undefined, keyboardOpen: touch.keyboardOpen,
    canFiles: s.capabilities?.file_transfer, filesOpen: showFiles, onFiles: () => {
      // The dialog is outside the session, so full screen would hide it.
      if (full.on) full.toggle();
      setShowFiles(true);
    },
    canClipboard: clipboardOn, clipboardOpen: showClipboard, clipboardPending: clipboard.pendingWrite,
    onClipboard: () => setShowClipboard(v => !v),
    canAudio: audioOn, audioMuted: audio.muted, audioBlocked: audio.blocked, onAudio: audio.toggle,
    windowControls: onBar && !full.on ? windowControls : undefined,
    lead: onBar && windowControls && macButtons ? MAC_BUTTONS : undefined,
    isFullscreen: full.on, onFullscreen: full.toggle,
    onDisconnect: end,
  };

  return (
    <>
    {!onBar && !full.on && title}
    <div
      ref={sessionRef}
      data-testid="viewer-session"
      // The bar is docked beside the remote screen, never over it, so the
      // stage keeps every pixel and mouse mapping stays exact.
      // On a phone, how it is held says where things go (src/phone/styles.ts).
      {...(canHost
        ? { style: { flex: 1, minHeight: 0, minWidth: 0, display: 'flex', flexDirection: sessionFlexDirection(position), background: '#000', position: 'relative' } }
        : { 'data-pd-phone-session': position === 'left' ? 'left' : 'right' })}
    >
      {showBar && (
        canHost ? <SessionBar {...bar} />
          : <PhoneBar {...bar} onBack={onBack} modifiers={touch.modifiers} onModifier={touch.toggleModifier} onKey={touch.pressKey} />
      )}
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
        {terminal && <TerminalStage t={t} channel={link.getTerminalChannel()} allowed={s.capabilities?.terminal !== false} />}
        {/* Scrolls only for a picture in its original size that does not fit. */}
        {!terminal && <div data-testid="viewer-scroll" style={{ position: 'absolute', inset: 0, display: 'flex', overflow: original ? 'auto' : 'hidden' }}>
        <div style={{ position: 'relative', flex: 'none', margin: 'auto', width: original?.width ?? '100%', height: original?.height ?? '100%', ...(touch.zoom.scale > 1 ? { transformOrigin: '0 0', transform: `translate(${touch.zoom.x}px, ${touch.zoom.y}px) scale(${touch.zoom.scale})` } : {}) }}>
        <video
          ref={videoRef}
          autoPlay
          muted
          tabIndex={0}
          // Pinned to its box. As a flex item with width:100% its minimum
          // height came from the frame's aspect ratio, so a 4:3 screen grew
          // taller than the window and lost its bottom rows.
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: stretched ? 'fill' : 'contain', display: 'block', cursor: canInput && !ownPointer.on ? 'crosshair' : 'default', outline: 'none', touchAction: 'none' }}
          {...touch.touchHandlers}
          onMouseMove={e => {
            if (!canInput) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const shape = pictureShape(e.currentTarget, rect, stretched);
            const n = pxToNorm(e.clientX - rect.left, e.clientY - rect.top, rect, shape.width, shape.height);
            if (!n) return;
            // Beside the picture, with nothing dragged there.
            if (ownPointer.on && !e.buttons && (n.x < 0 || n.x > 1 || n.y < 0 || n.y > 1)) pointerAway();
            else link.sendInput({ type: 'mouse_move', x: n.x, y: n.y });
          }}
          onMouseLeave={pointerAway}
          // Letting go counts wherever it happens, or the button stays held there.
          onPointerDown={e => { if (e.pointerType === 'mouse') e.currentTarget.setPointerCapture?.(e.pointerId); }}
          onMouseDown={e => { if (clipboardOn) clipboard.flushPending(); if (!canInput) return; e.preventDefault(); focusScreen(); link.sendInput({ type: 'mouse_down', button: e.button }); }}
          onMouseUp={e => { if (!canInput) return; e.preventDefault(); link.sendInput({ type: 'mouse_up', button: e.button }); }}
          onContextMenu={e => e.preventDefault()}
          {...keys}
        />
        {last.picture}
        {showCursor && link.cursor && videoRef.current && (() => {
          // Drawn inside the zoomed box, so in its own measure.
          const zoomed = touch.zoom.scale;
          const seen = videoRef.current.getBoundingClientRect();
          const box = new DOMRect(0, 0, seen.width / zoomed, seen.height / zoomed);
          const shape = pictureShape(videoRef.current, box, stretched);
          const p = normToPx(link.cursor.x, link.cursor.y, box, shape.width, shape.height);
          return p ? <RemotePointer left={p.left} top={p.top} scale={zoomed} theirs={ownPointer.on && canInput} /> : null;
        })()}
        </div>
        </div>}
        {/* In the stage, so it can never cover the docked bar. */}
        {keepNumbers && connected && !terminal && <StatsOverlay stats={stats} targetKbps={s.quality.bitrate_kbps} t={t} corner="bottom-left" />}
        {clipboardOn && showClipboard && (
          <ClipboardPanel
            sync={clipboard}
            t={t}
            onClose={() => setShowClipboard(false)}
            // The backend reads the system clipboard; on Android the webview
            // may, behind its own confirmation.
            canReadOnRequest={clipboard.access === 'granted' || typeof navigator.clipboard?.readText === 'function'}
            style={canHost ? { position: 'absolute', top: 12, right: 12 } : { position: 'absolute', inset: 'auto 8px 8px', width: 'auto', maxHeight: 'calc(100% - 16px)', overflow: 'auto' }}
          />
        )}
        {full.on && (
          <FullscreenPill t={t} name={name} barOpen={full.barOpen} onBar={full.toggleBar} onLeave={full.toggle} />
        )}
        {!canHost && canInput && <TouchHint />}
        {!connected && (
          <SessionNotice
            t={t} name={name} waiting={s.waiting} takenBy={s.takenBy} idledOut={s.idledOut}
            kind={over ?? (s.gaveUp ? 'gaveUp' : 'lost')}
            onAgain={over ? s.connect : s.retry}
            onClose={end}
          />
        )}
        {/* The host's sound; never shown, the bar holds its control. */}
        <audio ref={audio.ref} data-role="remote-audio" style={{ display: 'none' }} />
      </div>
      {showFiles && connected && <FileTransferModal ftChannel={link.getFtChannel()} onClose={() => setShowFiles(false)} />}
    </div>
    </>
  );
}
