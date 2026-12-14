import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useNotify } from '@pd/ui';
import { SessionIcon, type SessionIconName } from '@pd/viewer';
import type { PermissionProfile } from '../types';

/** `PendingApproval::shown` in src-tauri/src/lib.rs. */
interface ApprovalReq {
  viewer_id: string;
  remote_ip: string;
  /** The account's name, when they are signed in. */
  name?: string | null;
  /** Which password let them ask; picks the permissions they get. */
  profile?: PermissionProfile;
  can?: Partial<Record<'input' | 'file_transfer' | 'clipboard' | 'audio', boolean>>;
}

type Answer = 'allow' | 'watch' | 'decline' | 'unanswered';

const KNOWN_PROFILES: readonly PermissionProfile[] = ['attended', 'unattended'];
/** Matches the agent's own limit. */
const SECONDS = 60;

const BUTTON = { flex: 1, height: 40, borderRadius: 8, font: 'inherit', fontSize: 14, fontWeight: 600, cursor: 'pointer' } as const;

/** Someone wants to connect to this machine: who, what they will be able to
 *  do, and the answer. Nobody answering for 60 s declines.
 *
 *  Every colour below is a --pd-sys-* token, which no uploaded theme may
 *  declare: nothing may hide or disguise this question. */
export function ApprovalDialog() {
  const { t } = useTranslation('viewer');
  const { notify } = useNotify();
  const [req, setReq] = useState<ApprovalReq | null>(null);
  const [secs, setSecs] = useState(SECONDS);
  const [watchOnly, setWatchOnly] = useState(false);
  const declineRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const messageId = useId();

  const reqRef = useRef<ApprovalReq | null>(null);
  reqRef.current = req;

  const show = (r: ApprovalReq) => {
    if (reqRef.current) return; // already showing one
    reqRef.current = r;
    setReq(r);
    setWatchOnly(false);
    setSecs(SECONDS);
  };

  // Two mechanisms so the prompt is reliable: a Tauri event (instant) and a
  // poll of get_pending_approval (works even if the event doesn't arrive).
  // Both failures stay silent — they're deliberately redundant, so either
  // one failing to register/poll is covered by the other still working.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<ApprovalReq>('approval-request', (e) => show(e.payload))
      .then((u) => { unlisten = u; })
      .catch(() => {});

    const poll = setInterval(() => {
      if (reqRef.current) return;
      invoke<ApprovalReq | null>('get_pending_approval')
        .then((p) => { if (p) show(p); })
        .catch(() => {});
    }, 1500);

    return () => { unlisten?.(); clearInterval(poll); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const respond = (answer: Answer) => {
    const asked = reqRef.current;
    reqRef.current = null;
    setReq(null);
    // Deliberate action (accept/decline a specific viewer): if this fails, the
    // host would otherwise believe they answered when the agent never heard it.
    if (asked) invoke('respond_approval', { viewerId: asked.viewer_id, answer }).catch(() => notify.error(t('notify:approvalFailed')));
  };

  useEffect(() => {
    if (!req) return;
    const started = Date.now();
    // By the clock: a window behind others gets its timers late.
    const timer = setInterval(() => setSecs(Math.max(0, SECONDS - Math.floor((Date.now() - started) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [req]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (req && secs === 0) respond('unanswered'); }, [req, secs]);

  // Focus lands on Decline, the safe answer, so a stray Enter never lets
  // someone in. Esc also declines. It is caught in the capture phase and
  // stopped there, so a Login or Confirm dialog underneath does not also
  // treat the same key press as its own Esc.
  useEffect(() => {
    if (!req) return;
    declineRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      respond('decline');
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);

  if (!req) return null;

  const can: Array<[boolean | undefined, SessionIconName, string]> = [
    [true, 'screen', t('viewer:approval.can.see')],
    [req.can?.input && !watchOnly, 'keys', t('viewer:approval.can.input')],
    [req.can?.clipboard, 'clipboard', t('viewer:approval.can.clipboard')],
    [req.can?.file_transfer, 'files', t('viewer:approval.can.files')],
    [req.can?.audio, 'sound', t('viewer:approval.can.audio')],
  ];
  const how = req.profile && KNOWN_PROFILES.includes(req.profile) ? `viewer:approval.from.${req.profile}` : 'viewer:approval.from.unknown';

  // On <body>, next to the shared Modal: #root has a stacking position of its
  // own, so from inside it no zIndex can reach above a dialog that is outside.
  return createPortal(
    <div
      style={{
        // Above the shared Modal (1200) and the toasts (1100): an incoming
        // connection must never wait, unseen, behind a Login or Confirm
        // dialog while its 60 seconds run.
        position: 'fixed', inset: 0, zIndex: 1300, padding: 16, overflow: 'auto',
        background: 'var(--pd-sys-overlay, rgba(5, 8, 13, 0.72))', backdropFilter: 'blur(2px)',
        display: 'flex',
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        style={{
          width: 420, maxWidth: '100%', margin: 'auto', boxSizing: 'border-box',
          display: 'flex', flexDirection: 'column', gap: 18,
          fontSize: 13, lineHeight: 1.45, color: 'var(--pd-sys-text-1, #e6edf3)',
          background: 'var(--pd-sys-surface-bg, #161b22)',
          border: 'var(--pd-sys-surface-border, 1px solid rgba(38,198,218,0.35))',
          borderRadius: 'var(--pd-sys-radius, 12px)', padding: 26,
          boxShadow: 'var(--pd-sys-surface-shadow, 0 20px 60px rgba(0,0,0,0.55))',
          animation: 'pd-pop 140ms ease-out',
        }}
      >
        <div>
          <h1 id={titleId} style={{ margin: 0, fontSize: 18, fontWeight: 700, lineHeight: 1.3, overflowWrap: 'anywhere' }}>
            {req.name ? t('viewer:approval.titleName', { name: req.name }) : t('viewer:approval.title')}
          </h1>
          <p id={messageId} style={{ margin: '4px 0 0', color: 'var(--pd-sys-text-2, #b3bdca)' }}>
            <span data-testid="approval-from">{t(how, { ip: req.remote_ip })}</span>{' '}
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{t('viewer:approval.declinesIn', { secs })}</span>
          </p>
        </div>

        {req.can && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9, padding: '14px 16px', borderRadius: 10, background: 'var(--pd-sys-accent-bg, rgba(38,198,218,0.12))' }}>
            <strong style={{ fontWeight: 600 }}>{t('viewer:approval.ableTo')}</strong>
            <ul data-testid="approval-can" style={{ display: 'contents', listStyle: 'none' }}>
              {can.filter(([on]) => on).map(([, icon, label]) => (
                <li key={icon} style={{ display: 'flex', alignItems: 'center', gap: 10 }}><SessionIcon name={icon} />{label}</li>
              ))}
            </ul>
          </div>
        )}

        {req.can?.input && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer' }}>
            <span style={{ flex: 1 }}>
              {t('viewer:approval.watchOnly')}
              <small style={{ display: 'block', fontSize: 12, color: 'var(--pd-sys-text-2, #b3bdca)' }}>{t('viewer:approval.watchOnlyNote')}</small>
            </span>
            <input
              type="checkbox" checked={watchOnly} onChange={e => setWatchOnly(e.target.checked)}
              style={{ flex: 'none', width: 18, height: 18, margin: 0, accentColor: 'var(--pd-sys-accent, #26c6da)' }}
            />
          </label>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            ref={declineRef} type="button" onClick={() => respond('decline')}
            style={{ ...BUTTON, border: '1px solid var(--pd-sys-border, #30363d)', background: 'transparent', color: 'var(--pd-sys-text-1, #e6edf3)' }}
          >
            {t('viewer:approval.reject')}
          </button>
          <button
            type="button" onClick={() => respond(watchOnly ? 'watch' : 'allow')}
            style={{ ...BUTTON, border: '1px solid transparent', background: 'var(--pd-sys-accent, #26c6da)', color: 'var(--pd-sys-accent-ink, #0d1117)' }}
          >
            {t('viewer:approval.accept')}
          </button>
        </div>
      </div>
      <style>{`@keyframes pd-pop{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:scale(1)}}@media (prefers-reduced-motion: reduce){[role='alertdialog']{animation:none!important}}`}</style>
    </div>,
    document.body,
  );
}
