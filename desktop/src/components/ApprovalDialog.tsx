import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useNotify } from '@pd/ui';
import type { PermissionProfile } from '../types';

interface ApprovalReq {
  viewer_id: string;
  remote_ip: string;
  /** The permission profile the session will run under if accepted. Absent
   *  from a host build older than profiles. */
  profile?: PermissionProfile;
}

const KNOWN_PROFILES: readonly PermissionProfile[] = ['attended', 'unattended'];

/** Attended-access prompt. The agent emits `approval-request` for every
 *  incoming connection; the host must accept or reject. Auto-rejects after
 *  60s (matching the agent-side timeout) so a stale prompt can't hang.
 *
 *  Every colour below is a --pd-sys-* token, which no uploaded theme may
 *  declare. This prompt used to survive theming by accident, because it still
 *  held hardcoded hex while the rest of the app moved to tokens; the pending
 *  token-adoption work would have removed that accident silently. Reading
 *  reserved tokens makes the protection a decision that survives it. */
export function ApprovalDialog() {
  const { t } = useTranslation('viewer');
  const { notify } = useNotify();
  const [req, setReq] = useState<ApprovalReq | null>(null);
  const [secs, setSecs] = useState(60);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const rejectRef = useRef<HTMLButtonElement | null>(null);
  const titleId = useId();
  const messageId = useId();

  const reqRef = useRef<ApprovalReq | null>(null);
  reqRef.current = req;

  const show = (r: ApprovalReq) => {
    if (reqRef.current) return; // already showing one
    setReq(r);
    setSecs(60);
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

  const respond = (approved: boolean) => {
    // Deliberate action (accept/reject a specific viewer): if this fails, the
    // host would otherwise believe they answered when the agent never heard it.
    if (req) invoke('respond_approval', { viewerId: req.viewer_id, approved }).catch(() => notify.error(t('notify:approvalFailed')));
    setReq(null);
    if (timer.current) clearInterval(timer.current);
  };

  useEffect(() => {
    if (!req) return;
    timer.current = setInterval(() => {
      setSecs((s) => {
        if (s <= 1) { respond(false); return 0; }
        return s - 1;
      });
    }, 1000);
    return () => { if (timer.current) clearInterval(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);

  // Focus lands on Reject, the safe answer, so a stray Enter never lets
  // someone in. Esc also rejects. It is caught in the capture phase and
  // stopped there, so a Login or Confirm dialog underneath does not also
  // treat the same key press as its own Esc.
  useEffect(() => {
    if (!req) return;
    rejectRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      respond(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req]);

  if (!req) return null;

  // On <body>, next to the shared Modal: #root has a stacking position of its
  // own, so from inside it no zIndex can reach above a dialog that is outside.
  return createPortal(
    <div
      style={{
        // Above the shared Modal (1200) and the toasts (1100): an incoming
        // connection must never wait, unseen, behind a Login or Confirm
        // dialog while its 60-second auto-reject runs.
        position: 'fixed', inset: 0, zIndex: 1300,
        background: 'var(--pd-sys-overlay, rgba(5, 8, 13, 0.72))', backdropFilter: 'blur(2px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        style={{
          width: 340,
          background: 'var(--pd-sys-surface-bg, #161b22)',
          border: 'var(--pd-sys-surface-border, 1px solid rgba(38,198,218,0.35))',
          borderRadius: 'var(--pd-sys-radius, 12px)', padding: 22,
          boxShadow: 'var(--pd-sys-surface-shadow, 0 20px 60px rgba(0,0,0,0.55))',
          animation: 'pd-pop 140ms ease-out',
        }}
      >
        <div id={titleId} style={{ fontSize: 15, fontWeight: 700, color: 'var(--pd-sys-text-1, #e6edf3)', marginBottom: 6 }}>
          {t('viewer:approval.title')}
        </div>
        <div id={messageId} style={{ fontSize: 12, color: 'var(--pd-sys-text-2, #b3bdca)', marginBottom: 16, lineHeight: 1.5 }}>
          {t('viewer:approval.message')}
          <br />{t('viewer:approval.fromIp')} <span style={{ color: 'var(--pd-sys-accent, #26c6da)', fontFamily: 'monospace' }}>{req.remote_ip}</span>
          {req.profile && KNOWN_PROFILES.includes(req.profile) && (
            <><br /><span data-testid="approval-profile">{t(`viewer:approval.profile.${req.profile}`)}</span></>
          )}
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            ref={rejectRef}
            onClick={() => respond(false)}
            style={{ flex: 1, padding: '9px 0', borderRadius: 7, border: '1px solid var(--pd-sys-border-dim, #30363d)', background: 'transparent', color: 'var(--pd-sys-danger, #f0a0a0)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
          >
            {t('viewer:approval.reject')}
          </button>
          <button
            onClick={() => respond(true)}
            style={{ flex: 1, padding: '9px 0', borderRadius: 7, border: 'none', background: 'var(--pd-sys-accent, #26c6da)', color: 'var(--pd-sys-accent-ink, #0d1117)', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
          >
            {t('viewer:approval.accept', { secs })}
          </button>
        </div>
      </div>
      <style>{`@keyframes pd-pop{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:scale(1)}}`}</style>
    </div>,
    document.body,
  );
}
