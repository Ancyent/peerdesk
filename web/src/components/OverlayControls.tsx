import React from 'react';
import { useTranslation } from 'react-i18next';
import { QualitySelector, DisplaySelector, formatPeerId, viewerActions, type DisplayInfo, type QualitySettings } from '@pd/viewer';
import { DEFAULT_TOOLBAR_POSITION, TOOLBAR_EDGE as EDGE, isVerticalToolbar, shellPlacement, type ToolbarPosition } from '../lib/toolbarPosition';

interface Props {
  peerId: string;
  latencyMs: number | null;
  fps: number | null;
  isViewOnly: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  fullscreenTargetRef: React.RefObject<HTMLElement | null>;
  onDisconnect: () => void;
  onCtrlAltDel: () => void;
  onToggleViewOnly: () => void;
  onFileTransfer: () => void;
  onQualityChange: (q: QualitySettings) => void;
  showStats: boolean;
  onToggleStats: () => void;
  showCursor: boolean;
  onToggleCursor: () => void;
  displays: DisplayInfo[];
  currentDisplay: number;
  onDisplayChange: (index: number) => void;
  /** `undefined` means the host never said — an agent older than this feature. Treated as permitted, because it is. */
  canFileTransfer?: boolean;
  /** Same three-state reading as `canFileTransfer`. `false` means the agent drops every input event. */
  canInput?: boolean;
  /** Which edge of the session the controls dock to. Defaults to the left edge, where they always were. */
  position?: ToolbarPosition;
  /** The host announced clipboard sync. Unlike the others, only an explicit
   *  `true` shows the control: older agents never synced the clipboard. */
  canClipboard?: boolean;
  onClipboard?: () => void;
  clipboardOpen?: boolean;
  /** Text copied on the host is waiting to be copied here (the browser
   *  refused to write it without a click). */
  clipboardPending?: boolean;
  /** The host announced audio. Only an explicit `true` shows the mute
   *  control: older agents send no sound. */
  canAudio?: boolean;
  /** No sound is playing (muted by the user, or held by the browser). */
  audioMuted?: boolean;
  /** The browser holds the sound until the user clicks. */
  audioBlocked?: boolean;
  onToggleAudio?: () => void;
}

// Glyphs for the open / collapse buttons: they point the way the panel grows.
const ARROWS: Record<ToolbarPosition, { open: string; collapse: string }> = {
  left: { open: '›', collapse: '‹' },
  right: { open: '‹', collapse: '›' },
  top: { open: '▾', collapse: '▴' },
  bottom: { open: '▴', collapse: '▾' },
};

function latencyColor(ms: number | null): string {
  if (ms === null) return 'var(--text-3)';
  if (ms < 50) return 'var(--green)';
  if (ms < 150) return 'var(--yellow)';
  return 'var(--red)';
}

export function OverlayControls(props: Props) {
  const { t } = useTranslation('viewer');
  const {
    peerId, latencyMs, fps, isViewOnly, videoRef, fullscreenTargetRef,
    onDisconnect, onCtrlAltDel, onToggleViewOnly, onFileTransfer, onQualityChange,
    showStats, onToggleStats, showCursor, onToggleCursor,
    displays, currentDisplay, onDisplayChange, canFileTransfer, canInput,
    position = DEFAULT_TOOLBAR_POSITION,
    canClipboard, onClipboard, clipboardOpen = false, clipboardPending = false,
    canAudio, audioMuted = false, audioBlocked = false, onToggleAudio,
  } = props;
  const showClipboard = canClipboard === true && !!onClipboard;
  const showAudio = canAudio === true && !!onToggleAudio;
  const audioIcon = audioMuted ? '🔇' : '🔊';
  const audioTitle = audioBlocked
    ? t('viewer:audio.blockedTitle')
    : audioMuted ? t('viewer:audio.unmuteTitle') : t('viewer:audio.muteTitle');
  const vertical = isVerticalToolbar(position);
  const arrows = ARROWS[position];

  // The host denied keyboard and mouse. Every event we send is dropped at the
  // agent, so offering controls that only make sense when input works would be
  // a lie; say so once instead. `undefined` means an agent older than this
  // feature, which permits input — never hide on silence.
  const inputDenied = canInput === false;

  const [collapsed, setCollapsed] = React.useState(true);
  // Dragged offset along the free axis, remembered with the edge it was made
  // on: it means nothing along another edge, so a position change drops it.
  const [dragged, setDragged] = React.useState<{ position: ToolbarPosition; offset: number } | null>(null);
  const offset = dragged?.position === position ? dragged.offset : null;
  const [qOpen, setQOpen] = React.useState(false);
  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const fullscreenLabel = isFullscreen ? t('viewer:controls.exitFullscreen') : t('viewer:controls.fullscreen');
  const shellRef = React.useRef<HTMLDivElement | null>(null);
  const drag = React.useRef<{ start: number; startOffset: number } | null>(null);

  React.useEffect(() => {
    const onFs = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = () => {
    const el = fullscreenTargetRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else el.requestFullscreen?.();
  };

  const handleScreenshot = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    canvas.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `peerdesk-${Date.now()}.png`;
      a.click();
      URL.revokeObjectURL(url);
    });
  };

  // The handle slides the controls along the edge they are docked to: up and
  // down for a side bar, left and right for a top or bottom bar. Clamped to
  // the session so the controls can never be dragged out of reach.
  const onHandleDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const el = shellRef.current;
    const startOffset = el ? (vertical ? el.offsetTop : el.offsetLeft) : EDGE;
    drag.current = { start: vertical ? e.clientY : e.clientX, startOffset };
  };
  const onHandleMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const el = shellRef.current;
    const parent = el?.parentElement;
    const room = vertical
      ? (parent?.clientHeight || window.innerHeight) - (el?.offsetHeight ?? 0)
      : (parent?.clientWidth || window.innerWidth) - (el?.offsetWidth ?? 0);
    const delta = (vertical ? e.clientY : e.clientX) - drag.current.start;
    const max = Math.max(EDGE, room - EDGE);
    setDragged({ position, offset: Math.max(EDGE, Math.min(max, drag.current.startOffset + delta)) });
  };
  const onHandleUp = (e: React.PointerEvent) => {
    drag.current = null;
    (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
  };

  const dragHandle = (
    <div
      data-role="drag-handle"
      onPointerDown={onHandleDown}
      onPointerMove={onHandleMove}
      onPointerUp={onHandleUp}
      title={t('viewer:controls.dragToMove')}
      style={{
        cursor: 'grab', touchAction: 'none', color: 'var(--text-3)',
        fontSize: 13, lineHeight: 1, textAlign: 'center', userSelect: 'none',
        padding: vertical ? '2px 0' : '0 4px',
      }}
    >
      ⠿
    </div>
  );

  // Every colour below is a theme token, or an accent / danger tint mixed from
  // one, so a theme (and the light appearance) reaches the controls.
  const tint = (token: string, pct: number) => `color-mix(in srgb, var(${token}) ${pct}%, transparent)`;

  // Compact icon button (collapsed pill + header controls).
  const iconBtn = (danger?: boolean): React.CSSProperties => ({
    width: 28, height: 28, padding: 0, flexShrink: 0,
    border: `1px solid ${danger ? tint('--red', 30) : 'var(--border-dim)'}`,
    borderRadius: 6,
    background: danger ? 'var(--red-bg)' : tint('--accent', 7),
    color: danger ? 'var(--red)' : 'var(--text-2)',
    fontSize: 14, cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  });

  // Wider labelled button (expanded panel). Full width in a side panel, sized
  // to its label in a top or bottom bar.
  const btn = (active?: boolean, danger?: boolean): React.CSSProperties => ({
    padding: '5px 10px',
    border: `1px solid ${active ? tint('--accent', 40) : danger ? tint('--red', 30) : 'var(--border-dim)'}`,
    borderRadius: 7,
    background: active ? tint('--accent', 15) : danger ? 'var(--red-bg)' : tint('--accent', 6),
    color: danger ? 'var(--red)' : active ? 'var(--accent)' : 'var(--text-2)',
    fontSize: 11, fontWeight: active ? 600 : 400, cursor: 'pointer',
    display: 'flex', alignItems: 'center', gap: 5,
    whiteSpace: 'nowrap', width: vertical ? '100%' : 'auto',
  });

  const shellBase: React.CSSProperties = {
    position: 'absolute', zIndex: 10,
    // Opaque: the controls float over the remote screen, whose pixels can be
    // anything, so a translucent chrome wash would leave the text unreadable.
    background: 'var(--bg-surface)',
    backdropFilter: 'blur(12px)',
    border: '1px solid var(--border)',
    borderRadius: 10,
    boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
    display: 'flex', boxSizing: 'border-box',
    ...shellPlacement(position, offset),
  };
  const shellAttrs = {
    ref: shellRef,
    'data-testid': 'viewer-controls',
    'data-position': position,
    'data-orientation': vertical ? 'vertical' : 'horizontal',
  };

  const pendingDot = (
    <span aria-hidden="true" style={{
      position: 'absolute', top: 2, right: 2, width: 7, height: 7, borderRadius: '50%',
      background: 'var(--yellow)',
    }} />
  );

  if (collapsed) {
    return (
      <div
        {...shellAttrs}
        data-collapsed="true"
        style={{
          ...shellBase,
          alignItems: 'center', gap: 4,
          ...(vertical ? { width: 36, padding: '4px 0' } : { height: 36, padding: '0 4px' }),
        }}
      >
        {dragHandle}
        <button style={iconBtn()} title={t('viewer:controls.open')} aria-label={t('viewer:controls.open')} onClick={() => setCollapsed(false)}>{arrows.open}</button>
        {showClipboard && clipboardPending && (
          // Collapsed, the panel button is out of sight: surface the one
          // thing that needs the user, host text waiting to be copied here.
          <button data-role="clipboard-pending-pill" style={{ ...iconBtn(), position: 'relative' }}
            title={t('viewer:clipboard.pendingTitle')} aria-label={t('viewer:clipboard.pendingTitle')} onClick={onClipboard}>
            📋{pendingDot}
          </button>
        )}
        {showAudio && (
          // Muting is a one-click job: it stays on the collapsed pill.
          <button data-role="audio-pill" style={{ ...iconBtn(), position: 'relative' }}
            title={audioTitle} aria-label={audioTitle} aria-pressed={audioMuted} onClick={onToggleAudio}>
            {audioIcon}{audioBlocked && pendingDot}
          </button>
        )}
        <button style={iconBtn()} title={fullscreenLabel} aria-label={fullscreenLabel} onClick={toggleFullscreen}>⛶</button>
        <button style={iconBtn(true)} title={t('viewer:controls.disconnect')} aria-label={t('viewer:controls.disconnect')} onClick={onDisconnect}>✕</button>
      </div>
    );
  }

  return (
    <div
      {...shellAttrs}
      data-collapsed="false"
      style={{
        ...shellBase,
        ...(vertical
          ? { width: 230, gap: 7, padding: 8, overflowY: 'auto' }
          : { flexWrap: 'wrap', alignItems: 'center', gap: 6, padding: 6 }),
      }}
    >
      {/* header: drag handle + collapse/fullscreen/disconnect */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
        <div style={vertical ? { flex: 1 } : undefined}>{dragHandle}</div>
        <button style={iconBtn()} title={t('viewer:controls.collapse')} aria-label={t('viewer:controls.collapse')} onClick={() => setCollapsed(true)}>{arrows.collapse}</button>
        <button style={iconBtn()} title={fullscreenLabel} aria-label={fullscreenLabel} onClick={toggleFullscreen}>⛶</button>
        <button style={iconBtn(true)} title={t('viewer:controls.disconnect')} aria-label={t('viewer:controls.disconnect')} onClick={onDisconnect}>✕</button>
      </div>

      {/* latency / fps */}
      <div style={{
        fontSize: 11, fontFamily: 'monospace', fontWeight: 700,
        background: tint('--accent', 12), border: '1px solid var(--border)',
        borderRadius: 7, padding: '3px 10px', color: latencyColor(latencyMs),
        display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'center',
        flexShrink: 0, whiteSpace: 'nowrap',
      }}>
        {latencyMs !== null ? `${latencyMs}ms` : '—'}
        <span style={{ color: tint('--accent', 30) }}>·</span>
        <span style={{ color: 'var(--text-2)' }}>{fps !== null ? `${fps}fps` : '—'}</span>
      </div>

      {/* monitor picker — only here, when expanded */}
      {displays.length > 1 && (
        <DisplaySelector displays={displays} current={currentDisplay} onChange={onDisplayChange} t={t} inline />
      )}

      {/* The actions both viewers share, in the shared order. */}
      {viewerActions({ canFileTransfer, canClipboard, canAudio }).map(({ id, icon }) => {
        switch (id) {
          case 'stats':
            return <button key={id} style={btn(showStats)} aria-pressed={showStats} onClick={onToggleStats}>{icon} {t('viewer:controls.stats')}</button>;
          case 'cursor':
            return <button key={id} style={btn(showCursor)} aria-pressed={showCursor} onClick={onToggleCursor}>{icon} {t('viewer:controls.cursor')}</button>;
          case 'quality':
            return (
              <div key={id} style={{ position: 'relative', flexShrink: 0 }}>
                <button style={btn(qOpen)} aria-expanded={qOpen} onClick={() => setQOpen(o => !o)}>{icon} {t('viewer:controls.quality')}</button>
                <div data-role="quality-menu" style={{
                  // A side panel scrolls when the window is short, and that would clip
                  // an absolutely placed menu, so there it unfolds in place. A top or
                  // bottom bar opens it away from the edge it sits on.
                  ...(vertical
                    ? { marginTop: 6 }
                    : { position: 'absolute', left: 0, zIndex: 20, ...(position === 'bottom' ? { bottom: '110%' } : { top: '110%' }) }),
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-dim)', borderRadius: 8, padding: 8, display: qOpen ? 'block' : 'none',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
                }}>
                  <QualitySelector onChange={onQualityChange} t={t} />
                </div>
              </div>
            );
          case 'files':
            return <button key={id} style={btn()} onClick={onFileTransfer}>{icon} {t('viewer:controls.files')}</button>;
          case 'clipboard':
            return onClipboard ? (
              <button key={id} data-role="clipboard-button" style={{ ...btn(clipboardOpen), position: 'relative' }} onClick={onClipboard}
                title={clipboardPending ? t('viewer:clipboard.pendingTitle') : t('viewer:clipboard.buttonTitle')} aria-pressed={clipboardOpen}>
                {icon} {t('viewer:clipboard.button')}{clipboardPending && pendingDot}
              </button>
            ) : null;
          case 'audio':
            return onToggleAudio ? (
              <button key={id} data-role="audio-button" style={{ ...btn(!audioMuted), position: 'relative' }} onClick={onToggleAudio}
                title={audioTitle} aria-pressed={audioMuted}>
                {audioIcon} {audioMuted ? t('viewer:audio.unmute') : t('viewer:audio.mute')}{audioBlocked && pendingDot}
              </button>
            ) : null;
        }
      })}
      {/* Web only from here on: the view-only toggle, screenshot and Ctrl+Alt+Del. */}
      {inputDenied ? (
        <div
          title={t('viewer:controls.inputDisabledHint')}
          style={{
            padding: '5px 10px', borderRadius: 7, fontSize: 11,
            border: `1px solid ${tint('--red', 30)}`, background: 'var(--red-bg)',
            color: 'var(--red)', display: 'flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
          }}
        >
          🔒 {t('viewer:controls.inputDisabled')}
        </div>
      ) : (
        // The view-only toggle only means something while input is possible:
        // with input denied the session is already view-only and nothing the
        // user does here can change that.
        <button style={btn(isViewOnly)} aria-pressed={isViewOnly} onClick={onToggleViewOnly}>👁 {isViewOnly ? t('viewer:controls.viewOnlyOn') : t('viewer:controls.viewOnly')}</button>
      )}
      <button style={btn()} onClick={handleScreenshot}>📸 {t('viewer:controls.screenshot')}</button>
      {!inputDenied && (
        <button style={btn()} onClick={onCtrlAltDel}>⌨ {t('viewer:controls.ctrlAltDel')}</button>
      )}

      <div style={{ fontSize: 10, color: 'var(--text-3)', fontFamily: 'monospace', textAlign: 'center', whiteSpace: 'nowrap', padding: vertical ? 0 : '0 4px' }}>
        {formatPeerId(peerId)}
      </div>
    </div>
  );
}
