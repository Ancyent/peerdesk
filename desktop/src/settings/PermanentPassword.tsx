import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { InlineError, useConfirm, useNotify } from '@pd/ui';
import type { AgentStatus } from '../types';
import { passwordErrorKey, validatePasswordPair } from '../lib/password';

interface Props {
  /** Generated password shown on the home screen, if that is the one in use. */
  visiblePassword: AgentStatus['password'];
  passwordSet: AgentStatus['password_set'];
  managedByService: AgentStatus['managed_by_service'];
  /** Called after a password was set, to refresh the status. */
  onChanged?: () => void;
}

const inputStyle = {
  width: '100%', background: 'var(--bg-hover)', border: '1px solid var(--border-dim)', borderRadius: 6,
  padding: '8px 12px', fontSize: 12, color: 'var(--text-1)', boxSizing: 'border-box' as const,
};
const labelStyle = { fontSize: 10, color: 'var(--text-3)', marginBottom: 5, textTransform: 'uppercase' as const };

/**
 * Generating a new password replaces a permanent one the host chose, which
 * would lock out whoever connects with it unattended: ask first. Resolves
 * true at once when the generated password is the one in use.
 */
export function useConfirmPasswordReset(status: Pick<AgentStatus, 'password' | 'password_set'>) {
  const { t } = useTranslation('settings');
  const confirm = useConfirm();
  return async (): Promise<boolean> => {
    if (!(status.password_set === true && !status.password)) return true;
    return confirm({
      title: t('settings:access.password.replaceConfirm.title'),
      message: t('settings:access.password.replaceConfirm.message'),
      confirmLabel: t('settings:access.password.replaceConfirm.confirm'),
      cancelLabel: t('common:cancel'),
      tone: 'danger',
    });
  };
}

/**
 * The host's own connect password ("permanent password"): set or change it,
 * never shown. When the installed PeerDesk service owns this machine the app
 * may not write its config, so it shows the administrator command instead.
 */
export function PermanentPassword({ visiblePassword, passwordSet, managedByService, onChanged }: Props) {
  const { t } = useTranslation('settings');
  const { notify } = useNotify();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [command, setCommand] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!managedByService) return;
    let alive = true;
    invoke<string | null>('service_password_command')
      .then((c) => { if (alive) setCommand(c); })
      .catch(() => { if (alive) setCommand(null); });
    return () => { alive = false; };
  }, [managedByService]);

  if (managedByService) {
    return (
      <div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 8 }}>{t('settings:access.password.serviceIntro')}</div>
        {command && (
          <>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>{t('settings:access.password.serviceRun')}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg-base)', border: '1px solid var(--border-dim)', borderRadius: 6, padding: '8px 10px' }}>
              <code data-testid="service-password-command" style={{ flex: 1, fontSize: 11, color: 'var(--accent)', fontFamily: 'monospace', wordBreak: 'break-all' }}>{command}</code>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(command)
                    .then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })
                    .catch(() => notify.error(t('notify:clipboardFailed')));
                }}
                style={{ background: 'var(--bg-hover)', border: '1px solid var(--border-dim)', borderRadius: 4, padding: '2px 8px', fontSize: 10, color: 'var(--text-2)', cursor: 'pointer', flexShrink: 0 }}
              >
                {copied ? '✓' : t('settings:access.password.copyCommand')}
              </button>
            </div>
            <div style={{ fontSize: 10, color: 'var(--text-3)', marginTop: 6 }}>{t('settings:access.password.serviceAfter')}</div>
          </>
        )}
      </div>
    );
  }

  const chosenIsSet = passwordSet === true && !visiblePassword;
  const statusText = chosenIsSet
    ? t('settings:access.password.statusSet')
    : visiblePassword
      ? t('settings:access.password.statusGenerated')
      : t('settings:access.password.statusNone');

  const submit = async () => {
    const problem = validatePasswordPair(password, confirm);
    if (problem) {
      setError(t(passwordErrorKey(problem)!));
      return;
    }
    setError('');
    setBusy(true);
    try {
      await invoke('set_password', { password });
      setPassword('');
      setConfirm('');
      notify.success(t('settings:access.password.saved'));
      onChanged?.();
    } catch (e) {
      const raw = String(e);
      const key = passwordErrorKey(raw);
      setError(key ? t(key) : t('settings:access.password.errors.generic', { message: raw }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
        <span style={{ width: 7, height: 7, borderRadius: '50%', background: chosenIsSet ? 'var(--green)' : 'var(--text-3)', flexShrink: 0 }} />
        <div data-testid="permanent-password-status" style={{ fontSize: 12, color: 'var(--text-1)' }}>{statusText}</div>
      </div>
      <div style={{ fontSize: 10, color: 'var(--text-2)', marginBottom: 12 }}>{t('settings:access.password.desc')}</div>

      <div style={{ marginBottom: 10 }}>
        <div style={labelStyle}>{chosenIsSet ? t('settings:access.password.newLabel') : t('settings:access.permanentPasswordLabel')}</div>
        <input
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => { setPassword(e.target.value); setError(''); }}
          placeholder={t('settings:access.permanentPasswordPlaceholder')}
          aria-invalid={Boolean(error) || undefined}
          style={inputStyle}
        />
      </div>
      <div style={{ marginBottom: 10 }}>
        <div style={labelStyle}>{t('settings:access.password.confirmLabel')}</div>
        <input
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => { setConfirm(e.target.value); setError(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !busy) submit(); }}
          aria-invalid={Boolean(error) || undefined}
          style={inputStyle}
        />
      </div>
      {error && <div style={{ marginBottom: 10 }}><InlineError size={11}>{error}</InlineError></div>}
      <button
        onClick={submit}
        disabled={busy || !password}
        style={{ background: 'var(--accent)', border: 'none', padding: '6px 14px', borderRadius: 5, fontSize: 11, color: 'var(--accent-ink)', fontWeight: 700, cursor: busy || !password ? 'not-allowed' : 'pointer', opacity: busy || !password ? 0.6 : 1 }}
      >
        {busy
          ? t('settings:access.password.saving')
          : chosenIsSet ? t('settings:access.password.change') : t('settings:access.password.set')}
      </button>
      <div style={{ fontSize: 10, color: 'var(--text-3)', marginTop: 8 }}>{t('settings:access.password.appliesNow')}</div>
    </div>
  );
}
