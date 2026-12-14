import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import i18n, { resolveLanguage } from '../i18n';
import { SessionIcon } from '@pd/viewer';
import type { AppSettings } from '../types';
import { allowOnMac, reopenOnMac, useMacPermissions } from './macPermissions';
import { canControl, endVisitorSession, pauseVisitor, useVisitor } from './visitor';

const BUTTON: CSSProperties = {
  flex: 'none', height: 32, padding: '0 14px', font: 'inherit', fontWeight: 600, whiteSpace: 'nowrap',
  color: 'var(--pd-sys-text-1)', background: 'transparent', border: '1px solid var(--pd-sys-border)',
  borderRadius: 8, cursor: 'pointer',
};

/** The small window on top of everything while someone is connected here: who
 *  it is, what they can do, and the two ways to stop it. It can be dragged
 *  anywhere and folded into a strip, which still says someone is here.
 *
 *  Only --pd-sys-* colours, like the approval prompt: no uploaded theme may
 *  hide that someone is watching. */
export function HostBar() {
  const { t } = useTranslation('home');
  const visitor = useVisitor();
  const [failed, setFailed] = useState(false);
  const mac = useMacPermissions();
  const [mayControl, setMayControl] = useState(false);

  useEffect(() => {
    const follow = (s: AppSettings) => {
      void i18n.changeLanguage(resolveLanguage(s.language));
      setMayControl(s.access_mode === 'full');
    };
    invoke<AppSettings>('get_settings').then(follow).catch(() => {});
    let gone = false;
    let stop: (() => void) | undefined;
    listen<AppSettings>('settings-changed', e => follow(e.payload))
      .then((unlisten) => { if (gone) unlisten(); else stop = unlisten; })
      .catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);
  useEffect(() => setFailed(false), [visitor]);
  const [folded, setFolded] = useState(false);
  const fold = (on: boolean) => { invoke('fold_host_bar', { folded: on }).then(() => setFolded(on)).catch(() => {}); };

  if (!visitor) return null;
  const controls = canControl(visitor);
  const act = (what: Promise<unknown>) => { setFailed(false); what.catch(() => setFailed(true)); };
  const who = visitor.name ?? t('home:visitor.someone');
  // Let in with control, and macOS is what holds it back: without a word here,
  // clicks that do nothing look like a fault.
  const macBlocks = !visitor.control && mayControl && mac !== null && !mac.control;
  const what = t(controls ? 'home:visitor.controls' : macBlocks ? 'home:visitor.macBlocks' : 'home:visitor.sees', { name: who });
  if (folded) return <Strip label={t('home:visitor.unfold', { what })} onOpen={() => fold(false)} />;

  return (
    <div
      data-tauri-drag-region
      style={{
        display: 'flex', alignItems: 'center', gap: 12, height: '100%', boxSizing: 'border-box', padding: '0 12px 0 18px',
        fontSize: 13, color: 'var(--pd-sys-text-1)', background: 'var(--pd-sys-surface-bg)',
        border: '1px solid var(--pd-sys-border)', userSelect: 'none', WebkitUserSelect: 'none',
      }}
    >
      <span aria-hidden style={{ display: 'flex', color: 'var(--pd-sys-accent)', pointerEvents: 'none' }}>
        <SessionIcon name={controls ? 'keys' : 'eye'} size={20} />
      </span>
      <h1
        role="status" data-tauri-drag-region title={`${who}, ${visitor.remote_ip}`}
        style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 14, fontWeight: 600, lineHeight: 1.25, display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }}
      >
        {failed ? t('home:visitor.failed') : what}
      </h1>
      {visitor.control && (
        <button type="button" style={BUTTON} onClick={() => act(pauseVisitor(!visitor.paused))}>
          {t(visitor.paused ? 'home:visitor.giveControl' : 'home:visitor.takeControl')}
        </button>
      )}
      {macBlocks && (
        <button type="button" style={BUTTON} onClick={() => act(mac.reopen ? reopenOnMac() : allowOnMac('control'))}>
          {t(mac.reopen ? 'home:mac.reopen' : 'home:visitor.allowControl')}
        </button>
      )}
      <button
        type="button" onClick={() => act(endVisitorSession())}
        style={{ ...BUTTON, color: 'var(--pd-sys-danger-ink)', background: 'var(--pd-sys-danger)', borderColor: 'transparent' }}
      >
        {t('home:visitor.disconnect')}
      </button>
      <button
        type="button" aria-label={t('home:visitor.fold')} title={t('home:visitor.fold')} onClick={() => fold(true)}
        style={{ ...BUTTON, display: 'flex', alignItems: 'center', padding: '0 7px', marginLeft: -4, borderColor: 'transparent' }}
      >
        <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M3 8h10" />
        </svg>
      </button>
    </div>
  );
}

/** The bar folded away. A click opens it, a drag moves it: a drag region would
 *  take the click too. */
function Strip({ label, onOpen }: { label: string; onOpen: () => void }) {
  const from = useRef<{ x: number; y: number } | null>(null);
  return (
    <button
      type="button" aria-label={label} title={label}
      onClick={onOpen}
      onPointerDown={(e) => { from.current = { x: e.clientX, y: e.clientY }; }}
      onPointerUp={() => { from.current = null; }}
      onPointerMove={(e) => {
        const at = from.current;
        if (!at || !(e.buttons & 1) || Math.hypot(e.clientX - at.x, e.clientY - at.y) < 4) return;
        from.current = null;
        getCurrentWindow().startDragging().catch(() => {});
      }}
      style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', padding: 0,
        background: 'var(--pd-sys-accent)', border: '1px solid var(--pd-sys-border)', cursor: 'pointer',
      }}
    >
      <span aria-hidden style={{ width: 36, height: 3, borderRadius: 2, background: 'var(--pd-sys-surface-bg)' }} />
    </button>
  );
}
