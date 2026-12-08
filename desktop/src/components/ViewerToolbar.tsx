import { Fragment, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { QualitySelector, formatPeerId, viewerActions, type QualitySettings } from '@pd/viewer';
import { DEFAULT_TOOLBAR_POSITION, isVerticalToolbar, type ToolbarPosition } from '../lib/toolbarPosition';

interface Props {
  peerId: string;
  onFullscreen: () => void;
  onFiles: () => void;
  onQualityChange: (q: QualitySettings) => void;
  /** The stats overlay is showing; its button reads as pressed. */
  showStats: boolean;
  onToggleStats: () => void;
  showCursor: boolean;
  onToggleCursor: () => void;
  onDisconnect: () => void;
  /** `undefined` means the host never said — an agent older than this feature. */
  canFileTransfer?: boolean;
  /** Same three-state reading as `canFileTransfer`. `false` means the agent drops every input event. */
  canInput?: boolean;
  /** Edge of the session the toolbar is docked to. Defaults to the top, where it always was. */
  position?: ToolbarPosition;
  /** The session is fullscreen; the fullscreen button then offers to leave it. */
  isFullscreen?: boolean;
  /** The host announced clipboard sync. Only an explicit `true` shows the
   *  control: agents older than the feature never synced the clipboard. */
  canClipboard?: boolean;
  onClipboard?: () => void;
  clipboardOpen?: boolean;
  /** Host text is waiting to be copied here (the local write was refused). */
  clipboardPending?: boolean;
  /** The host announced audio. Only an explicit `true` shows the mute
   *  control: older agents and hosts that do not share sound send none. */
  canAudio?: boolean;
  audioMuted?: boolean;
  /** The webview refused to start the sound; the next click starts it. */
  audioBlocked?: boolean;
  onToggleAudio?: () => void;
  /** Opens or closes the phone's on-screen keyboard. Given only on touch
   *  devices, where there is no physical keyboard to type with. */
  onKeyboard?: () => void;
  keyboardOpen?: boolean;
}

// The toolbar is a strip docked to one edge of the session, beside the remote
// screen rather than over it, so it never covers a pixel of the remote desktop
// and never sits in the way of mouse input. Across the top or bottom it shows
// labelled buttons; down a side it is a narrow column of icon buttons, each
// still named through its tooltip and aria-label.
export function ViewerToolbar({
  peerId, onFullscreen, onFiles, onQualityChange, showStats, onToggleStats, showCursor, onToggleCursor,
  onDisconnect, canFileTransfer, canInput, position = DEFAULT_TOOLBAR_POSITION, isFullscreen = false,
  canClipboard, onClipboard, clipboardOpen = false, clipboardPending = false,
  canAudio, audioMuted = false, audioBlocked = false, onToggleAudio,
  onKeyboard, keyboardOpen = false,
}: Props) {
  const { t } = useTranslation('viewer');
  const [qOpen, setQOpen] = useState(false);
  const vertical = isVerticalToolbar(position);

  const btn: CSSProperties = {
    background: 'none',
    border: 'none',
    color: 'var(--text-2)',
    fontSize: vertical ? 14 : 11,
    cursor: 'pointer',
    padding: vertical ? 0 : '4px 8px',
    borderRadius: 4,
    whiteSpace: 'nowrap',
    ...(vertical ? { width: 30, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center' } : {}),
  };

  // A toggle that is on reads as on: accent text on an accent tint, the same
  // way the web viewer's controls mark it.
  const pressedStyle: CSSProperties = {
    color: 'var(--accent)',
    background: 'color-mix(in srgb, var(--accent) 15%, transparent)',
  };

  // One button: icon + label across the top/bottom, icon alone down a side.
  // `pressed` makes it a toggle button (aria-pressed plus the active look);
  // `expanded` marks a button that opens a menu.
  const button = (
    icon: string, label: string, title: string, onClick: () => void,
    state: { pressed?: boolean; expanded?: boolean } = {},
  ) => (
    <button
      style={{ ...btn, ...(state.pressed || state.expanded ? pressedStyle : {}) }}
      onClick={onClick}
      title={title}
      aria-label={vertical ? label : undefined}
      aria-pressed={state.pressed}
      aria-expanded={state.expanded}
    >
      {vertical ? icon : `${icon} ${label}`}
    </button>
  );

  // The quality menu opens away from the docked edge, into the session.
  const menuPlacement: Record<ToolbarPosition, CSSProperties> = {
    top: { top: '110%', right: 0 },
    bottom: { bottom: '110%', right: 0 },
    left: { left: '110%', top: 0 },
    right: { right: '110%', top: 0 },
  };

  // The border faces the remote screen.
  const borderSide: Record<ToolbarPosition, CSSProperties> = {
    top: { borderBottom: '1px solid var(--border-dim)' },
    bottom: { borderTop: '1px solid var(--border-dim)' },
    left: { borderRight: '1px solid var(--border-dim)' },
    right: { borderLeft: '1px solid var(--border-dim)' },
  };

  const audioLabel = audioMuted ? t('viewer:audio.unmute') : t('viewer:audio.mute');
  const audioTitle = audioBlocked
    ? t('viewer:audio.blockedTitle')
    : audioMuted ? t('viewer:audio.unmuteTitle') : t('viewer:audio.muteTitle');
  const audioIcon = audioMuted ? '🔇' : '🔊';

  const fullscreenLabel = isFullscreen ? t('viewer:toolbar.exitFullscreen') : t('viewer:toolbar.fullscreen');

  const items: ReactNode = (
    <>
      {button('⛶', fullscreenLabel, fullscreenLabel, onFullscreen)}
      {onKeyboard && button('⌨', t('viewer:toolbar.keyboard'), t('viewer:toolbar.keyboardTitle'), onKeyboard, { pressed: keyboardOpen })}
      {/* The actions both viewers share, in the shared order. */}
      {viewerActions({ canFileTransfer, canClipboard, canAudio }).map(({ id, icon }) => {
        switch (id) {
          case 'stats':
            return <Fragment key={id}>{button(icon, t('viewer:toolbar.stats'), t('viewer:toolbar.statsTitle'), onToggleStats, { pressed: showStats })}</Fragment>;
          case 'cursor':
            return <Fragment key={id}>{button(icon, t('viewer:toolbar.cursor'), t('viewer:toolbar.cursorTitle'), onToggleCursor, { pressed: showCursor })}</Fragment>;
          case 'quality':
            return (
              <div key={id} style={{ position: 'relative' }}>
                {button(icon, t('viewer:toolbar.quality'), t('viewer:toolbar.quality'), () => setQOpen(o => !o), { expanded: qOpen })}
                <div data-role="quality-menu" style={{ position: 'absolute', ...menuPlacement[position], zIndex: 20, background: 'var(--bg-surface)',
                  border: '1px solid var(--border-dim)', borderRadius: 8, padding: 8, display: qOpen ? 'block' : 'none',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.5)' }}>
                  <QualitySelector onChange={onQualityChange} t={t} />
                </div>
              </div>
            );
          case 'files':
            return <Fragment key={id}>{button(icon, t('viewer:toolbar.files'), t('viewer:toolbar.filesTitle'), onFiles)}</Fragment>;
          case 'clipboard':
            return onClipboard ? (
              <button
                key={id}
                data-role="clipboard-button"
                style={{ ...btn, position: 'relative', ...(clipboardOpen ? pressedStyle : {}) }}
                onClick={onClipboard}
                title={clipboardPending ? t('viewer:clipboard.pendingTitle') : t('viewer:clipboard.buttonTitle')}
                aria-label={vertical ? t('viewer:clipboard.button') : undefined}
                aria-pressed={clipboardOpen}
              >
                {vertical ? icon : `${icon} ${t('viewer:clipboard.button')}`}
                {clipboardPending && (
                  <span data-role="clipboard-pending-dot" aria-hidden="true" style={{
                    position: 'absolute', top: 2, right: 2, width: 7, height: 7, borderRadius: '50%', background: 'var(--yellow)',
                  }} />
                )}
              </button>
            ) : null;
          case 'audio':
            return onToggleAudio ? (
              <button
                key={id}
                data-role="audio-button"
                style={{ ...btn, position: 'relative' }}
                onClick={onToggleAudio}
                title={audioTitle}
                aria-label={vertical ? audioLabel : undefined}
                aria-pressed={audioMuted}
              >
                {vertical ? audioIcon : `${audioIcon} ${audioLabel}`}
                {audioBlocked && (
                  <span data-role="audio-blocked-dot" aria-hidden="true" style={{
                    position: 'absolute', top: 2, right: 2, width: 7, height: 7, borderRadius: '50%', background: 'var(--yellow)',
                  }} />
                )}
              </button>
            ) : null;
        }
      })}

      {/* Parity with the web viewer's overlay: the host denied keyboard and
          mouse, every event is dropped at the agent, and the user is told
          rather than left to wonder why nothing responds. `undefined` means an
          agent older than this feature, which permits input. */}
      {canInput === false && (
        <span
          title={t('viewer:toolbar.inputDisabledTitle')}
          aria-label={vertical ? t('viewer:toolbar.inputDisabled') : undefined}
          style={{ color: 'var(--red)', fontSize: 11, padding: vertical ? '4px 0' : '4px 8px', display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
        >
          {vertical ? '🔒' : `🔒 ${t('viewer:toolbar.inputDisabled')}`}
        </span>
      )}
    </>
  );

  return (
    <div
      data-testid="viewer-toolbar"
      data-position={position}
      data-orientation={vertical ? 'vertical' : 'horizontal'}
      style={{
        position: 'relative', zIndex: 10, background: 'var(--bg-sidebar)', flexShrink: 0,
        display: 'flex', alignItems: 'center', gap: 4,
        ...borderSide[position],
        ...(vertical
          ? { flexDirection: 'column', width: 44, padding: '10px 0', boxSizing: 'border-box' }
          // Wraps onto a second row instead of overflowing a narrow window.
          : { flexDirection: 'row', flexWrap: 'wrap', padding: '4px 10px' }),
      }}
    >
      <span style={{ width: 6, height: 6, background: 'var(--accent)', borderRadius: '50%', animation: 'pulsedot 2s infinite', flexShrink: 0 }} />
      <span
        title={peerId}
        style={{
          color: 'var(--text-3)', fontSize: 10, fontFamily: 'monospace', whiteSpace: 'nowrap',
          ...(vertical ? { writingMode: 'vertical-rl', margin: '6px 0' } : { marginRight: 8 }),
        }}
      >
        {formatPeerId(peerId)}
      </span>

      {items}

      <div style={{ flex: 1 }} />

      <button
        onClick={onDisconnect}
        title={t('viewer:toolbar.disconnect')}
        aria-label={vertical ? t('viewer:toolbar.disconnect') : undefined}
        style={{
          background: 'var(--red-bg)', border: 'none', color: 'var(--red)', fontSize: 11, borderRadius: 4, cursor: 'pointer', fontWeight: 600,
          ...(vertical ? { width: 30, height: 30, padding: 0 } : { padding: '4px 10px' }),
        }}
      >
        {vertical ? '✕' : `✕ ${t('viewer:toolbar.disconnect')}`}
      </button>
      <style>{`@keyframes pulsedot{0%,100%{opacity:1}50%{opacity:.3}}`}</style>
    </div>
  );
}
