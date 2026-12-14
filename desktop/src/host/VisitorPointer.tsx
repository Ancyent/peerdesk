import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import i18n, { resolveLanguage } from '../i18n';
import type { AppSettings } from '../types';
import { useVisitor } from './visitor';

/** The visitor's own pointer, with their name. The window around it is see-
 *  through, lets every click pass, and is moved by Rust (host.rs). */
export function VisitorPointer() {
  const { t } = useTranslation('home');
  const visitor = useVisitor();
  useEffect(() => {
    invoke<AppSettings>('get_settings').then(s => i18n.changeLanguage(resolveLanguage(s.language))).catch(() => {});
  }, []);
  if (!visitor) return null;
  return (
    <div style={{ position: 'relative', height: '100%', overflow: 'hidden' }}>
      <svg width="20" height="22" viewBox="0 0 20 22" aria-hidden style={{ position: 'absolute', left: 0, top: 0 }}>
        <path d="M1 1 L1 17 L5.4 13 L8.2 19.6 L11 18.4 L8.2 12 L14 12 Z" fill="var(--pd-sys-accent)" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
      <span
        style={{
          position: 'absolute', left: 15, top: 18, maxWidth: 'calc(100% - 15px)', padding: '2px 8px', borderRadius: 9,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          background: 'var(--pd-sys-surface-bg)', color: 'var(--pd-sys-text-1)', fontSize: 12, lineHeight: '16px',
        }}
      >
        {visitor.name ?? t('home:visitor.someone')}
      </span>
    </div>
  );
}
