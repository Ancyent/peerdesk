import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import i18n, { resolveLanguage } from '../i18n';
import { SessionIcon } from '@pd/viewer';
import type { AppSettings } from '../types';
import { canControl, endVisitorSession, pauseVisitor, useVisitor } from './visitor';

const BUTTON: CSSProperties = {
  flex: 'none', height: 32, padding: '0 14px', font: 'inherit', fontWeight: 600, whiteSpace: 'nowrap',
  color: 'var(--pd-sys-text-1)', background: 'transparent', border: '1px solid var(--pd-sys-border)',
  borderRadius: 8, cursor: 'pointer',
};

/** The small window on top of everything while someone is connected here: who
 *  it is, what they can do, and the two ways to stop it.
 *
 *  Only --pd-sys-* colours, like the approval prompt: no uploaded theme may
 *  hide that someone is watching. */
export function HostBar() {
  const { t } = useTranslation('home');
  const visitor = useVisitor();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const follow = (s: Pick<AppSettings, 'language'>) => { void i18n.changeLanguage(resolveLanguage(s.language)); };
    invoke<AppSettings>('get_settings').then(follow).catch(() => {});
    let gone = false;
    let stop: (() => void) | undefined;
    listen<AppSettings>('settings-changed', e => follow(e.payload))
      .then((unlisten) => { if (gone) unlisten(); else stop = unlisten; })
      .catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);
  useEffect(() => setFailed(false), [visitor]);

  if (!visitor) return null;
  const controls = canControl(visitor);
  const act = (what: Promise<unknown>) => { setFailed(false); what.catch(() => setFailed(true)); };
  const who = visitor.name ?? t('home:visitor.someone');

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
        {failed ? t('home:visitor.failed') : t(controls ? 'home:visitor.controls' : 'home:visitor.sees', { name: who })}
      </h1>
      {visitor.control && (
        <button type="button" style={BUTTON} onClick={() => act(pauseVisitor(!visitor.paused))}>
          {t(visitor.paused ? 'home:visitor.giveControl' : 'home:visitor.takeControl')}
        </button>
      )}
      <button
        type="button" onClick={() => act(endVisitorSession())}
        style={{ ...BUTTON, color: 'var(--pd-sys-danger-ink)', background: 'var(--pd-sys-danger)', borderColor: 'transparent' }}
      >
        {t('home:visitor.disconnect')}
      </button>
    </div>
  );
}
