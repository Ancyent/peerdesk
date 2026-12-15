import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { orderedDisplays, type DisplayInfo } from './displays';
import { combosFor, type KeyCombo } from './keyCombos';
import {
  EXTRA_PRESETS, FPS_CHOICES, MBPS_CHOICES, PRESETS, clampCustom, nearest,
  type ExtraPresetId, type PresetId, type QualitySettings,
} from './quality';
import { SessionIcon, type SessionIconName } from './SessionIcon';
import { useSessionStyles } from './sessionStyles';
import type { LiveStats } from './stats';
import type { T } from './t';
import { DEFAULT_TOOLBAR_POSITION, isVerticalToolbar, type ToolbarPosition } from './toolbarPosition';

export interface SessionBarProps {
  t: T;
  /** The machine's name, or its ID when the account does not know it. */
  name: string;
  position?: ToolbarPosition;
  /** Anything but `up` leaves only the ways out: nothing else would be heard. */
  link: 'up' | 'trying' | 'ended';
  stats: LiveStats | null;

  /** A machine without a screen: nothing about pictures, keys or screens. */
  terminal?: boolean;
  displays: DisplayInfo[];
  display: number;
  onDisplay: (index: number) => void;
  /** The request for another screen would not reach the host. */
  displaysHeld?: boolean;

  quality: QualitySettings;
  onQuality: (q: QualitySettings) => void;
  showCursor: boolean;
  onShowCursor: (on: boolean) => void;
  keepNumbers: boolean;
  onKeepNumbers: (on: boolean) => void;
  onScreenshot?: () => void;

  /** `undefined` means the host never said: an agent older than this feature,
   *  which lets input through. Only `false` is a refusal. */
  canInput?: boolean;
  watchOnly: boolean;
  onWatchOnly: (on: boolean) => void;
  /** This viewer has a pointer of its own. Given only where it can. */
  ownPointer?: boolean;
  onOwnPointer?: (on: boolean) => void;
  onKeys: (combo: KeyCombo) => void;
  /** Same reading as `canInput`. Windows brings up its security screen only for
   *  the PeerDesk service, not for the app someone runs there. */
  canCtrlAltDel?: boolean;
  /** The machine being viewed is a Mac. */
  toMac?: boolean;
  /** Command counts as Ctrl there. Given only where it can: on a Mac's
   *  keyboard. */
  cmdAsCtrl?: boolean;
  onCmdAsCtrl?: (on: boolean) => void;
  /** Opens the phone's keyboard. Given only on touch devices. */
  onKeyboard?: () => void;
  keyboardOpen?: boolean;

  /** Same reading as `canInput`. */
  canFiles?: boolean;
  filesOpen?: boolean;
  onFiles: () => void;

  /** The host announced it. Older agents never had these two, so only an
   *  explicit yes shows them. */
  canClipboard: boolean;
  clipboardOpen: boolean;
  /** Text copied there waits to be copied here. */
  clipboardPending?: boolean;
  onClipboard: () => void;
  canAudio: boolean;
  audioMuted: boolean;
  /** The browser holds the sound until a click. */
  audioBlocked?: boolean;
  onAudio: () => void;

  /** The window's own buttons, where the session is a window without a frame.
   *  The empty parts of the bar then move it. */
  windowControls?: ReactNode;
  /** Room at its left end for the buttons macOS draws over the window. */
  lead?: number;

  isFullscreen: boolean;
  onFullscreen: () => void;
  onDisconnect: () => void;
}

type Pop = 'picture' | 'keys';

const WORDS: Record<PresetId, string> = { good: 'sharp', balanced: 'balanced', reaction: 'fast', custom: 'custom' };
const presetOf = (q: QualitySettings): PresetId =>
  (Object.keys(PRESETS) as Array<keyof typeof PRESETS>).find(id =>
    PRESETS[id].bitrate_kbps === q.bitrate_kbps && PRESETS[id].fps === q.fps && PRESETS[id].max_height === q.max_height,
  ) ?? 'custom';
/** The ready-made one under Custom that `q` is, if any. */
const extraOf = (q: QualitySettings): ExtraPresetId | null =>
  (Object.keys(EXTRA_PRESETS) as ExtraPresetId[]).find(id =>
    EXTRA_PRESETS[id].bitrate_kbps === q.bitrate_kbps && EXTRA_PRESETS[id].fps === q.fps && EXTRA_PRESETS[id].max_height === q.max_height,
  ) ?? null;

/** The session's controls, the same in both viewers. Docked to an edge beside
 *  the remote screen, never over it, so it hides none of it and the mouse
 *  lands where it points. */
export function SessionBar(p: SessionBarProps) {
  useSessionStyles();
  const { t, position = DEFAULT_TOOLBAR_POSITION } = p;
  const vertical = isVerticalToolbar(position);
  const bar = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);

  const toggle = (which: Pop) => (e: { currentTarget: HTMLButtonElement }) => {
    opener.current = e.currentTarget;
    setPop(open => (open === which ? null : which));
  };
  const close = () => setPop(null);
  const up = p.link === 'up';
  const refused = p.canInput === false;
  useEffect(() => { if (!up) setPop(null); }, [up]);
  useEffect(() => { if (refused) setPop(open => (open === 'keys' ? null : open)); }, [refused]);

  const button = (o: {
    icon: SessionIconName; label: string; title?: string; text?: boolean; role?: string;
    onClick: (e: { currentTarget: HTMLButtonElement }) => void;
    /** Works without a connection too. */
    always?: boolean;
    pressed?: boolean; expanded?: boolean; disabled?: boolean; dot?: string; danger?: boolean;
  }) => {
    const text = o.text && !vertical;
    return (
      <button
        type="button" data-pd-bar-btn data-role={o.role} data-icon={text ? undefined : ''} data-danger={o.danger ? '' : undefined}
        // Labels can be hidden by the width of the window, so the name never
        // depends on them.
        aria-label={o.label} title={o.title ?? o.label}
        aria-pressed={o.pressed} aria-expanded={o.expanded} disabled={o.disabled || (!up && !o.always)}
        onClick={o.onClick}
      >
        <SessionIcon name={o.icon} />
        {text && <span data-pd-bar-label>{o.label}</span>}
        {o.dot && <span data-pd-bar-dot data-role={o.dot} aria-hidden />}
      </button>
    );
  };

  const state = up ? p.stats?.route ?? 'connected' : p.link;
  const screens = orderedDisplays(p.displays);
  const drag = p.windowControls ? { 'data-tauri-drag-region': true } : undefined;

  return (
    <div
      ref={bar} data-pd-bar data-testid="session-bar" data-position={position} data-vertical={vertical ? '' : undefined}
      {...drag} style={p.lead && !vertical ? { paddingLeft: p.lead } : undefined}
      role="toolbar" aria-label={t('viewer:bar.label', { name: p.name })} aria-orientation={vertical ? 'vertical' : 'horizontal'}
    >
      <div data-pd-bar-row {...drag}>
        {vertical
          ? null
          : (
            <div data-pd-bar-name title={p.name} {...drag}>
              <strong {...drag}>{p.name}</strong>
              <span role="status" {...drag}>{t(`viewer:bar.state.${state}`)}</span>
            </div>
          )}

        {(refused || p.watchOnly) && !p.terminal && (
          <span data-pd-bar-badge title={t(refused ? 'viewer:bar.watchingHost' : 'viewer:bar.watchingOwn')}>
            <SessionIcon name="eye" size={17} />
            {!vertical && <span data-pd-bar-label>{t('viewer:bar.watching')}</span>}
          </span>
        )}

        {!p.terminal && screens.length > 1 && (
          <div data-pd-seg role="group" aria-label={t('viewer:bar.screens')}>
            {screens.map((d, i) => {
              const label = t('viewer:bar.screenTitle', { n: i + 1, width: d.width, height: d.height });
              return (
                <button
                  key={d.index} type="button" aria-label={label} aria-pressed={d.index === p.display}
                  title={up && p.displaysHeld ? t('viewer:bar.screensHeld') : label} disabled={!up || p.displaysHeld}
                  onClick={() => p.onDisplay(d.index)}
                >
                  {!vertical && <span data-pd-bar-seg-word>{t('viewer:bar.screen')} </span>}{i + 1}
                </button>
              );
            })}
          </div>
        )}

        {!p.terminal && button({ icon: 'picture', label: t('viewer:bar.picture'), text: true, expanded: pop === 'picture', onClick: toggle('picture') })}
        {!p.terminal && button({
          icon: 'keys', label: t('viewer:bar.keys'), text: true, expanded: pop === 'keys', onClick: toggle('keys'),
          disabled: refused, title: refused ? t('viewer:bar.watchingHost') : undefined,
        })}
        {p.onKeyboard && !refused && !p.watchOnly && button({
          icon: 'keyboard', label: t('viewer:bar.keyboard'), pressed: p.keyboardOpen, onClick: p.onKeyboard,
        })}
        {p.canFiles !== false && button({
          icon: 'files', label: t('viewer:bar.files'), text: true, expanded: p.filesOpen === true, onClick: p.onFiles, role: 'files-button',
        })}
        {p.canClipboard && button({
          icon: 'clipboard', label: t('viewer:clipboard.button'), role: 'clipboard-button', expanded: p.clipboardOpen, onClick: p.onClipboard,
          title: t(p.clipboardPending ? 'viewer:clipboard.pendingTitle' : 'viewer:clipboard.buttonTitle'),
          dot: p.clipboardPending ? 'clipboard-pending-dot' : undefined,
        })}
        {p.canAudio && button({
          icon: p.audioMuted ? 'mute' : 'sound', label: t('viewer:bar.sound'), role: 'audio-button', pressed: !p.audioMuted, onClick: p.onAudio,
          title: t(p.audioBlocked ? 'viewer:audio.blockedTitle' : p.audioMuted ? 'viewer:audio.unmuteTitle' : 'viewer:audio.muteTitle'),
          dot: p.audioBlocked ? 'audio-blocked-dot' : undefined,
        })}
        {button({
          icon: 'expand', label: t(p.isFullscreen ? 'viewer:bar.leaveFullscreen' : 'viewer:bar.fullscreen'),
          pressed: p.isFullscreen, onClick: p.onFullscreen, role: 'fullscreen-button', always: true,
        })}
      </div>
      {/* Outside the row, which scrolls when the window is too small for it: the
          way out must always be in sight. */}
      <button
        type="button" data-pd-bar-btn data-pd-bar-hang-up data-danger="" data-icon={vertical ? '' : undefined}
        aria-label={t('viewer:bar.disconnect')} title={t('viewer:bar.disconnect')} onClick={p.onDisconnect}
      >
        <SessionIcon name="hangUp" />
        <span>{t('viewer:bar.disconnect')}</span>
      </button>
      {p.windowControls}

      {pop && (
        <Popover
          label={t(`viewer:bar.${pop}`)} bar={bar} opener={opener} position={position} onClose={close}
        >
          {pop === 'picture' ? <PictureSettings {...p} /> : <KeysSettings {...p} onSent={close} />}
        </Popover>
      )}
    </div>
  );
}

const GAP = 8;

function Popover({ label, bar, opener, position, onClose, children }: {
  label: string; position: ToolbarPosition; onClose: () => void; children: ReactNode;
  bar: { current: HTMLDivElement | null }; opener: { current: HTMLButtonElement | null };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState(0);
  const latest = useRef(onClose);
  latest.current = onClose;
  const vertical = isVerticalToolbar(position);

  // In line with its button, moved as little as it takes to stay in the window.
  useLayoutEffect(() => {
    const place = () => {
      const b = bar.current?.getBoundingClientRect();
      const o = opener.current?.getBoundingClientRect();
      const me = ref.current?.getBoundingClientRect();
      if (!b || !o || !me) return;
      const [from, size, room] = vertical ? [o.top - b.top, me.height, b.height] : [o.left - b.left, me.width, b.width];
      setOffset(Math.max(GAP, Math.min(from, room - size - GAP)));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [bar, opener, vertical, label]);

  useEffect(() => {
    ref.current?.focus();
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!ref.current?.contains(target) && !opener.current?.contains(target)) latest.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [opener]);

  return (
    <div
      ref={ref} data-pd-pop role="dialog" aria-label={label} tabIndex={-1}
      onKeyDown={e => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
        opener.current?.focus();
      }}
      style={{
        ...(vertical ? { top: offset } : { left: offset }),
        [{ top: 'top', bottom: 'bottom', left: 'left', right: 'right' }[position]]: `calc(100% + ${GAP}px)`,
      }}
    >
      {children}
    </div>
  );
}

function Switch({ label, note, on, onChange, disabled }: {
  label: string; note?: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean;
}) {
  return (
    <button type="button" data-pd-switch role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}>
      <span>{label}{note && <small>{note}</small>}</span>
      <i aria-hidden />
    </button>
  );
}

const show = (n: number | null | undefined) => (n === null || n === undefined ? '–' : String(Math.round(n)));

export function PictureSettings({ t, quality, onQuality, stats, showCursor, onShowCursor, keepNumbers, onKeepNumbers, onScreenshot }: SessionBarProps) {
  const [custom, setCustom] = useState(() => presetOf(quality) === 'custom');
  const preset = custom ? 'custom' : presetOf(quality);
  // Under Custom: a ready-made picture, or else one's own.
  const [extra, setExtra] = useState<ExtraPresetId | null>(() => extraOf(quality));
  const [fps, setFps] = useState(() => nearest(FPS_CHOICES, quality.fps));
  const [mbps, setMbps] = useState(() => nearest(MBPS_CHOICES, quality.bitrate_kbps / 1000));
  const own = (f: number, m: number) => onQuality(clampCustom(f, m * 1000));

  const pick = (id: PresetId) => {
    setCustom(id === 'custom');
    if (id !== 'custom') onQuality(PRESETS[id]);
    else if (extra) onQuality(EXTRA_PRESETS[extra]);
    else own(fps, mbps);
  };
  const pickExtra = (id: ExtraPresetId) => { setExtra(id); onQuality(EXTRA_PRESETS[id]); };
  const pickFps = (f: number) => { setExtra(null); setFps(f); own(f, mbps); };
  const pickMbps = (m: number) => { setExtra(null); setMbps(m); own(fps, m); };
  const chips = (label: string, choices: readonly number[], on: number | null, word: string, choose: (n: number) => void) => (
    <div data-pd-pop-choice>
      <span>{label}</span>
      <div data-pd-seg role="group" aria-label={label}>
        {choices.map(n => (
          <button key={n} type="button" aria-pressed={n === on} aria-label={t(`viewer:picture.${word}`, { n })} onClick={() => choose(n)}>{n}</button>
        ))}
      </div>
    </div>
  );

  return (
    <>
      <div data-pd-seg role="group" aria-label={t('viewer:bar.picture')}>
        {(Object.keys(WORDS) as PresetId[]).map(id => (
          <button key={id} type="button" aria-pressed={id === preset} onClick={() => pick(id)}>
            {t(`viewer:picture.${WORDS[id]}`)}
          </button>
        ))}
      </div>
      <p>{t(`viewer:picture.${preset === 'custom' && extra ? extra : WORDS[preset]}Note`)}</p>
      {preset === 'custom' && (
        <>
          <div data-pd-pop-choice>
            <span>{t('viewer:picture.readyMade')}</span>
            <div data-pd-seg role="group" aria-label={t('viewer:picture.readyMade')}>
              {(Object.keys(EXTRA_PRESETS) as ExtraPresetId[]).map(id => (
                <button key={id} type="button" aria-pressed={id === extra} onClick={() => pickExtra(id)}>
                  {t(`viewer:picture.${id}`)}
                </button>
              ))}
            </div>
          </div>
          {chips(t('viewer:picture.fps'), FPS_CHOICES, extra ? null : fps, 'fpsChoice', pickFps)}
          {chips(t('viewer:picture.rate'), MBPS_CHOICES, extra ? null : mbps, 'mbpsChoice', pickMbps)}
        </>
      )}
      <dl data-pd-pop-numbers>
        <div><dt>{t('viewer:picture.fps')}</dt><dd>{show(stats?.fps)}</dd></div>
        <div><dt>{t('viewer:picture.delay')}</dt><dd>{stats?.rttMs == null ? '–' : `${show(stats.rttMs)} ms`}</dd></div>
        <div><dt>{t('viewer:picture.rate')}</dt><dd>{stats?.bitrateKbps == null ? '–' : (stats.bitrateKbps / 1000).toFixed(1)}</dd></div>
      </dl>
      <hr />
      <Switch label={t('viewer:picture.pointer')} on={showCursor} onChange={onShowCursor} />
      <Switch label={t('viewer:picture.keepNumbers')} on={keepNumbers} onChange={onKeepNumbers} />
      {onScreenshot && (
        <>
          <hr />
          <button type="button" data-pd-pop-item onClick={onScreenshot}>{t('viewer:picture.save')}</button>
        </>
      )}
    </>
  );
}

export function KeysSettings({ t, onKeys, canCtrlAltDel, toMac = false, cmdAsCtrl = true, onCmdAsCtrl, ownPointer = false, onOwnPointer, watchOnly, onWatchOnly, onSent, watchNote }: SessionBarProps & {
  onSent: () => void; watchNote?: string;
}) {
  const note = useId();
  const cannot = (id: KeyCombo) => id === 'ctrlAltDel' && canCtrlAltDel === false;
  return (
    <>
      <div>
        {combosFor(toMac).map(id => (
          <button
            key={id} type="button" data-pd-pop-item
            disabled={watchOnly || cannot(id)} aria-describedby={cannot(id) ? note : undefined}
            onClick={() => { onKeys(id); onSent(); }}
          >
            {t(`viewer:keys.${id}`)}
          </button>
        ))}
        {!toMac && canCtrlAltDel === false && <p id={note} data-pd-pop-note>{t('viewer:keys.ctrlAltDelNote')}</p>}
      </div>
      <hr />
      {/* Between two Macs Command is always Command. */}
      {onCmdAsCtrl && !toMac && (
        <Switch label={t('viewer:keys.cmdAsCtrl')} note={t('viewer:keys.cmdAsCtrlNote')} on={cmdAsCtrl} disabled={watchOnly} onChange={onCmdAsCtrl} />
      )}
      {onOwnPointer && (
        <Switch label={t('viewer:keys.ownPointer')} note={t('viewer:keys.ownPointerNote')} on={ownPointer} disabled={watchOnly} onChange={onOwnPointer} />
      )}
      <Switch label={t('viewer:keys.watchOnly')} note={watchNote ?? t('viewer:keys.watchOnlyNote')} on={watchOnly} onChange={onWatchOnly} />
    </>
  );
}

/** In full screen the bar is put away; this is the way back to it. */
export function FullscreenPill({ t, name, barOpen, onBar, onLeave }: {
  t: T; name: string; barOpen: boolean; onBar: () => void; onLeave: () => void;
}) {
  useSessionStyles();
  return (
    <div data-pd-full-pill data-testid="fullscreen-pill">
      <button type="button" aria-expanded={barOpen} title={t('viewer:bar.showBar')} onClick={onBar}>{name}</button>
      <button type="button" onClick={onLeave}>{t('viewer:bar.leaveFullscreen')}</button>
    </div>
  );
}
