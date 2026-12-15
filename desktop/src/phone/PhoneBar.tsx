import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  KeysSettings, PictureSettings, SessionIcon, orderedDisplays, useSessionStyles,
  type Modifier, type SessionBarProps, type SessionIconName,
} from '@pd/viewer';
import { useBack } from './back';
import { ExtraKeys } from './ExtraKeys';

interface Props extends SessionBarProps {
  /** To the list, with the session still running. */
  onBack: () => void;
  modifiers: ReadonlySet<Modifier>;
  onModifier: (m: Modifier) => void;
  onKey: (key: string) => void;
}

type Pop = 'picture' | 'more';

/** The session's controls on a phone: named buttons at the bottom, at the side
 *  when it is held sideways. What does not fit a thumb's reach is under More.
 *  Where each part goes is in styles.ts. */
export function PhoneBar(p: Props) {
  useSessionStyles();
  const { t } = p;
  const [pop, setPop] = useState<Pop | null>(null);
  const bar = useRef<HTMLElement>(null);
  const up = p.link === 'up';
  const close = () => setPop(null);
  useEffect(() => { if (!up) setPop(null); }, [up]);

  const button = (icon: SessionIconName, label: string, onClick: () => void, o: {
    pressed?: boolean; expanded?: boolean; always?: boolean; danger?: boolean; dot?: string;
  } = {}) => (
    <button
      type="button" aria-label={o.dot ? `${label}. ${o.dot}` : undefined} aria-pressed={o.pressed} aria-expanded={o.expanded}
      data-danger={o.danger ? '' : undefined} disabled={!up && !o.always} onClick={onClick}
    >
      <SessionIcon name={icon} size={24} />
      <span>{label}</span>
      {o.dot && <i data-pd-phone-dot />}
    </button>
  );
  const popButton = (which: Pop, icon: SessionIconName, label: string, dot?: string) =>
    button(icon, label, () => setPop(open => (open === which ? null : which)), { expanded: pop === which, dot });

  const watching = p.canInput === false || p.watchOnly;
  const screens = orderedDisplays(p.displays);
  const state = up ? p.stats?.route ?? 'connected' : p.link;

  return (
    <>
      <header data-pd-phone-top>
        <button type="button" data-pd-tap aria-label={t('viewer:phone.back')} onClick={p.onBack}><SessionIcon name="back" size={24} /></button>
        <div>
          <h1>{p.name}</h1>
          <p role="status">{t(`viewer:bar.state.${state}`)}{watching && up && ` · ${t('viewer:bar.watching')}`}</p>
        </div>
      </header>

      {/* The press leaves the keyboard alone: were it to go away then, the bar
          would move from under the finger before the tap is over. */}
      <nav ref={bar} data-pd-phone-bar onMouseDown={e => e.preventDefault()} aria-label={t('viewer:bar.label', { name: p.name })}>
        {p.onKeyboard && !watching && button('keys', t('viewer:phone.keyboard'), () => { close(); p.onKeyboard?.(); }, { pressed: p.keyboardOpen === true })}
        {!p.terminal && popButton('picture', 'picture', t('viewer:bar.picture'))}
        {p.canFiles !== false && button('files', t('viewer:bar.files'), p.onFiles)}
        {p.canAudio && button(p.audioMuted ? 'mute' : 'sound', t('viewer:bar.sound'), p.onAudio, {
          pressed: !p.audioMuted, dot: p.audioBlocked ? t('viewer:audio.blockedTitle') : undefined,
        })}
        {popButton('more', 'more', t('viewer:phone.more'), p.clipboardPending ? t('viewer:phone.pending') : undefined)}
        {button('hangUp', t('viewer:phone.end'), p.onDisconnect, { danger: true, always: true })}
      </nav>

      {p.keyboardOpen && !watching && up && (
        <ExtraKeys t={t} toMac={p.toMac} modifiers={p.modifiers} onModifier={p.onModifier} onKey={p.onKey} />
      )}

      {pop && (
        <PhonePop label={t(pop === 'picture' ? 'viewer:bar.picture' : 'viewer:phone.more')} bar={bar} onClose={close}>
          {pop === 'picture' ? <PictureSettings {...p} /> : (
            <>
              {screens.length > 1 && (
                <>
                  <div data-pd-seg role="group" aria-label={t('viewer:bar.screens')}>
                    {screens.map((d, i) => (
                      <button
                        key={d.index} type="button" aria-pressed={d.index === p.display} disabled={p.displaysHeld}
                        onClick={() => p.onDisplay(d.index)}
                      >
                        {t('viewer:bar.screen')} {i + 1}
                      </button>
                    ))}
                  </div>
                  {p.displaysHeld && <p>{t('viewer:bar.screensHeld')}</p>}
                  <hr />
                </>
              )}
              <div>
                {p.canClipboard && (
                  <button type="button" data-pd-pop-item onClick={() => { close(); p.onClipboard(); }}>
                    {t('viewer:clipboard.button')}
                    {p.clipboardPending && <i data-pd-phone-dot />}
                  </button>
                )}
                <button type="button" data-pd-pop-item onClick={() => { close(); p.onFullscreen(); }}>{t('viewer:bar.fullscreen')}</button>
              </div>
              <hr />
              {p.canInput === false
                ? <p>{t('viewer:bar.watchingHost')}</p>
                : <KeysSettings {...p} onSent={close} watchNote={t('viewer:phone.watchNote')} />}
            </>
          )}
        </PhonePop>
      )}
    </>
  );
}

function PhonePop({ label, bar, onClose, children }: {
  label: string; bar: { current: HTMLElement | null }; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  useBack(true, onClose);
  useEffect(() => {
    ref.current?.focus();
    // The buttons do their own opening and closing.
    const outside = (e: PointerEvent) => {
      const at = e.target as Node;
      if (!ref.current?.contains(at) && !bar.current?.contains(at)) latest.current();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [bar]);
  return (
    <div
      ref={ref} data-pd-pop data-pd-phone-pop role="dialog" aria-label={label} tabIndex={-1}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
    >
      {children}
    </div>
  );
}
