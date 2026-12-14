// The in-session clipboard panel, shared by the web and desktop viewers.
//
// Automatic sync covers most of the work; the panel is for what it cannot do
// on its own: show what was last copied on the host (and copy it here when
// the browser refused to write it without a click), send text by hand where
// the browser cannot read the clipboard, and ask for the permission that
// turns automatic sync on.
//
// Strings come in through `t` (each app owns its catalogs, under the
// `viewer:clipboard.*` keys) so this file needs no i18n library of its own.
import { useState, type CSSProperties } from 'react';
import { MAX_TEXT_BYTES, formatBytes } from './protocol';
import type { ClipboardSync } from './useClipboardSync';

type T = (key: string, vars?: Record<string, unknown>) => string;

export interface ClipboardPanelProps {
  sync: ClipboardSync;
  t: T;
  onClose: () => void;
  /** The local clipboard can be read on request (a button press), even if
   *  not automatically -- false hides "Send my clipboard". */
  canReadOnRequest: boolean;
  style?: CSSProperties;
}

const PREVIEW_CHARS = 2000;

// The theme tokens both apps declare (web branding.css, desktop styles.css),
// so the panel follows light, dark and uploaded themes like the rest of the
// viewer. It used to read --clip-* names that neither app defines, which left
// it on fixed fallback colours.
const C = {
  bg: 'var(--bg-surface)',
  border: 'var(--border-dim)',
  text: 'var(--text-1)',
  dim: 'var(--text-2)',
  accent: 'var(--accent)',
  accentInk: 'var(--accent-ink)',
  field: 'var(--bg-hover)',
  ok: 'var(--green)',
  warn: 'var(--yellow)',
  bad: 'var(--red)',
};

export function ClipboardPanel({ sync, t, onClose, canReadOnRequest, style }: ClipboardPanelProps) {
  const [draft, setDraft] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [sendState, setSendState] = useState<'idle' | 'sent' | 'failed'>('idle');

  const btn = (primary?: boolean): CSSProperties => ({
    padding: '6px 12px', borderRadius: 8, font: 'inherit', fontSize: 13, cursor: 'pointer',
    border: primary ? 'none' : `1px solid ${C.border}`,
    background: primary ? C.accent : 'transparent',
    color: primary ? C.accentInk : C.text, fontWeight: primary ? 600 : 400,
  });
  const label: CSSProperties = { color: C.dim, fontWeight: 600 };

  const status = (() => {
    switch (sync.access) {
      case 'granted':
        return <div data-role="clipboard-status" data-access="granted" style={{ color: C.ok }}>{t('viewer:clipboard.autoOn')}</div>;
      case 'prompt':
        return (
          <div data-role="clipboard-status" data-access="prompt" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1 }}>{t('viewer:clipboard.autoPrompt')}</span>
            <button style={btn(true)} onClick={() => { void sync.requestAccess(); }}>{t('viewer:clipboard.allow')}</button>
          </div>
        );
      case 'denied':
        return <div data-role="clipboard-status" data-access="denied" style={{ color: C.warn }}>{t('viewer:clipboard.autoDenied')}</div>;
      default:
        return <div data-role="clipboard-status" data-access="unsupported" style={{ color: C.dim }}>{t('viewer:clipboard.autoUnsupported')}</div>;
    }
  })();

  const notice = sync.notice && (
    <div data-role="clipboard-notice" style={{ color: C.bad }}>
      {t(sync.notice.kind === 'remote_too_large' ? 'viewer:clipboard.remoteTooLarge' : 'viewer:clipboard.localTooLarge', {
        size: formatBytes(sync.notice.size), limit: formatBytes(MAX_TEXT_BYTES),
      })}
    </div>
  );

  const remote = sync.remoteText;
  const send = () => {
    const r = sync.sendText(draft);
    if (r === 'sent') { setDraft(''); setSendState('sent'); }
    else if (r !== 'too_large') setSendState('failed');
  };

  return (
    <div
      data-testid="clipboard-panel"
      role="dialog"
      aria-label={t('viewer:clipboard.title')}
      style={{
        width: 320, maxWidth: 'calc(100vw - 32px)', boxSizing: 'border-box',
        background: C.bg, color: C.text, border: `1px solid ${C.border}`, borderRadius: 14,
        boxShadow: '0 18px 50px -8px rgb(0 0 0 / 0.55)', padding: 14,
        display: 'flex', flexDirection: 'column', gap: 12,
        fontSize: 13, lineHeight: 1.45, zIndex: 30,
        ...style,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <div style={{ flex: 1, fontWeight: 600 }}>{t('viewer:clipboard.title')}</div>
        <button aria-label={t('viewer:clipboard.close')} title={t('viewer:clipboard.close')} onClick={onClose}
          style={{ ...btn(), display: 'flex', padding: 6, borderColor: 'transparent' }}>
          <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      {status}
      {notice}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={label}>{t('viewer:clipboard.fromRemote')}</div>
        {remote === null ? (
          <div data-role="clipboard-remote-empty" style={{ color: C.dim }}>{t('viewer:clipboard.nothingYet')}</div>
        ) : (
          <>
            <pre data-role="clipboard-remote" style={{
              margin: 0, maxHeight: 120, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
              background: C.field, border: `1px solid ${C.border}`, borderRadius: 8, padding: 8,
              fontSize: 12, fontFamily: 'ui-monospace, monospace',
            }}>
              {remote.length > PREVIEW_CHARS ? `${remote.slice(0, PREVIEW_CHARS)}…` : remote}
            </pre>
            {sync.pendingWrite && (
              <div data-role="clipboard-pending" style={{ color: C.warn }}>{t('viewer:clipboard.pending')}</div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ flex: 1, color: C.dim }}>{t('viewer:clipboard.chars', { count: remote.length })}</span>
              {copyState === 'copied' && <span style={{ color: C.ok }}>{t('viewer:clipboard.copied')}</span>}
              {copyState === 'failed' && <span style={{ color: C.bad }}>{t('viewer:clipboard.copyFailed')}</span>}
              <button style={btn(sync.pendingWrite)} onClick={() => {
                void sync.copyRemote().then(ok => setCopyState(ok ? 'copied' : 'failed'));
              }}>{t('viewer:clipboard.copy')}</button>
            </div>
          </>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={label}>{t('viewer:clipboard.toRemote')}</div>
        <textarea
          value={draft}
          onChange={e => { setDraft(e.target.value); setSendState('idle'); }}
          placeholder={t('viewer:clipboard.placeholder')}
          rows={3}
          style={{
            resize: 'vertical', background: C.field, color: C.text,
            border: `1px solid ${C.border}`, borderRadius: 8, padding: 8, fontSize: 12,
            fontFamily: 'ui-monospace, monospace', outline: 'none', boxSizing: 'border-box', width: '100%',
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>
            {sendState === 'sent' && <span style={{ color: C.ok }}>{t('viewer:clipboard.sent')}</span>}
            {sendState === 'failed' && <span style={{ color: C.bad }}>{t('viewer:clipboard.readFailed')}</span>}
          </span>
          {canReadOnRequest && (
            <button style={btn()} onClick={() => {
              void sync.sendLocalClipboard().then(r => {
                if (r === 'sent') setSendState('sent');
                else if (r === 'failed' || r === 'unavailable') setSendState('failed');
              });
            }}>{t('viewer:clipboard.sendClipboard')}</button>
          )}
          <button style={btn(true)} disabled={!draft} onClick={send}>{t('viewer:clipboard.send')}</button>
        </div>
      </div>
    </div>
  );
}
