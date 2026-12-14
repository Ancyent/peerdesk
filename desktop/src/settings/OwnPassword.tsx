import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Input, Modal, ROW_BUTTON, useConfirm, useNotify } from '@pd/ui';
import type { AgentStatus } from '../types';
import { MIN_PASSWORD_CHARS, passwordErrorKey, validatePassword } from '../lib/password';
import { CopyButton } from '../components/CopyButton';

/**
 * Giving up the password the host chose locks out whoever connects with it
 * unattended: ask first. Resolves true at once when there is none.
 */
export function useConfirmPasswordReset(status: Pick<AgentStatus, 'own_password' | 'both_passwords'>) {
  const { t } = useTranslation('settings');
  const confirm = useConfirm();
  return async (): Promise<boolean> => {
    if (!status.own_password) return true;
    return confirm({
      title: t('settings:password.replace.title'),
      message: t(status.both_passwords ? 'settings:password.replace.messageBoth' : 'settings:password.replace.message'),
      confirmLabel: t(status.both_passwords ? 'settings:password.stopOwn' : 'settings:password.replace.confirm'),
      cancelLabel: t('common:cancel'),
      tone: 'danger',
    });
  };
}

const TITLE = { margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text-1)' } as const;
const FOOT = { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 22 } as const;

interface Props {
  /** One is in use already: this changes it. */
  isSet: boolean;
  /** What is decided now about asking someone here first. */
  asking: boolean;
  /** The temporary password keeps working beside it. */
  both: boolean;
  onClose: () => void;
  /** The password is in use. `ask`: someone here is still asked first. */
  onSaved: (ask: boolean) => void;
}

/** The host's own connect password: set or change it, never shown. */
export function OwnPasswordDialog({ isSet, asking, both, onClose, onSaved }: Props) {
  const { t } = useTranslation(['settings', 'common']);
  const { notify } = useNotify();
  const titleId = useId();
  const hintId = useId();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  // A new one is for reaching this machine with nobody at it.
  const [open, setOpen] = useState(isSet ? !asking : true);
  const [refused, setRefused] = useState('');
  const [busy, setBusy] = useState(false);

  const problem = validatePassword(password);
  const missing = MIN_PASSWORD_CHARS - [...password].length;
  const ready = !problem && password === again;
  // While typing only what cannot come right by typing on is an error.
  const wrong = refused
    || (problem && problem !== 'password_too_short' && password.trim() ? t(passwordErrorKey(problem)!) : '')
    || (!problem && again && !password.startsWith(again) ? t('settings:password.errors.password_mismatch') : '');
  const hint = password && missing > 0 ? t('settings:password.toGo', { n: missing })
    : missing > 0 ? t('settings:password.atLeast')
      : ready ? t('settings:password.match') : t('settings:password.typeAgain');

  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    try {
      await invoke('set_password', { password, ask: !open });
      notify.success(t('settings:password.saved'));
      onSaved(!open);
    } catch (e) {
      const raw = String(e);
      const key = passwordErrorKey(raw);
      setRefused(key ? t(key) : t('settings:password.errors.generic', { message: raw }));
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!busy) onClose(); }} labelledBy={titleId} width={440}>
      <form onSubmit={e => { e.preventDefault(); void save(); }} style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--text-2)' }}>
        <h2 id={titleId} style={TITLE}>{t(isSet ? 'settings:password.changeTitle' : 'settings:password.setTitle')}</h2>
        <p style={{ margin: '4px 0 16px' }}>{t(isSet ? 'settings:password.changeIntro' : both ? 'settings:password.setIntroBoth' : 'settings:password.setIntro')}</p>
        <Input
          label={t('settings:password.new')} type="password" autoComplete="new-password" value={password}
          onChange={v => { setPassword(v); setRefused(''); }} error={Boolean(wrong) && Boolean(problem || refused)}
        />
        <div style={{ height: 14 }} />
        <Input
          label={t('settings:password.again')} type="password" autoComplete="new-password" value={again}
          onChange={v => { setAgain(v); setRefused(''); }} error={Boolean(wrong) && !problem && !refused}
        />
        <div id={hintId} aria-live="polite" style={{ minHeight: 20, marginTop: 10 }}>
          {wrong ? <InlineError size={13}>{wrong}</InlineError> : hint}
        </div>
        <label style={{ display: 'flex', gap: 9, marginTop: 12, color: 'var(--text-1)', cursor: 'pointer' }}>
          <input type="checkbox" checked={open} onChange={e => setOpen(e.target.checked)} style={{ flex: 'none', width: 16, height: 16, margin: '1px 0 0', accentColor: 'var(--accent)' }} />
          <span>{t('settings:password.letIn')}<small style={{ display: 'block', fontSize: 12, color: 'var(--text-2)' }}>{t('settings:password.letInNote')}</small></span>
        </label>
        <div style={FOOT}>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>{t('common:cancel')}</Button>
          <Button type="submit" loading={busy} disabled={!ready}>{t(isSet ? 'settings:password.change' : 'settings:password.set')}</Button>
        </div>
      </form>
    </Modal>
  );
}

/** The service owns the password, and only an administrator may change it. */
export function ServicePasswordDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation(['settings', 'common']);
  const titleId = useId();
  const [command, setCommand] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    let gone = false;
    invoke<string | null>('service_password_command')
      .then(c => { if (!gone) setCommand(c); }, () => { if (!gone) setCommand(null); });
    return () => { gone = true; };
  }, []);

  return (
    <Modal open onClose={onClose} labelledBy={titleId} width={480}>
      <div style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--text-2)' }}>
        <h2 id={titleId} style={TITLE}>{t('settings:password.changeTitle')}</h2>
        <p style={{ margin: '4px 0 14px' }}>{t('settings:password.service')}</p>
        {command && (
          <>
            <p style={{ margin: '0 0 8px' }}>{t('settings:password.serviceRun')}</p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 8px 8px 12px', border: '1px solid var(--border-dim)', borderRadius: 8, background: 'var(--bg-base)' }}>
              <code data-testid="service-password-command" style={{ flex: 1, fontSize: 12, color: 'var(--text-1)', wordBreak: 'break-all', userSelect: 'text' }}>{command}</code>
              <CopyButton text={command} label={t('settings:copy')} style={ROW_BUTTON} />
            </div>
            <p style={{ margin: '10px 0 0' }}>{t('settings:password.serviceAfter')}</p>
          </>
        )}
        <div style={FOOT}><Button onClick={onClose}>{t('common:close')}</Button></div>
      </div>
    </Modal>
  );
}
