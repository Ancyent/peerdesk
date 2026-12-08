import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { useTranslation } from 'react-i18next';
import { useAgentContext } from '../context/AppContext';
import { useConfirmPasswordReset } from './PermanentPassword';

export function AccountSettings() {
  const { status } = useAgentContext();
  const { t } = useTranslation('settings');
  const [newPwd, setNewPwd] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const confirmReset = useConfirmPasswordReset(status);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion(null));
  }, []);

  const handleReset = async () => {
    if (!(await confirmReset())) return;
    try {
      setNewPwd(await invoke<string>('reset_password'));
    } catch {
      /* ignore */
    }
  };

  return (
    <div style={{ padding: '20px 24px' }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 20 }}>{t('settings:account.title')}</div>

      <div style={{ fontSize: 10, color: 'var(--text-2)', letterSpacing: 1, fontWeight: 600, marginBottom: 10, paddingBottom: 6, borderBottom: '1px solid var(--border-dim)', textTransform: 'uppercase' }}>{t('settings:account.sectionDeviceInfo')}</div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: '1px solid var(--border-dim)' }}>
        <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('settings:account.peerIdLabel')}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ fontSize: 12, color: 'var(--accent)', fontFamily: 'monospace' }}>
            {status.peer_id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')}
          </div>
          <button
            onClick={() => { navigator.clipboard.writeText(status.peer_id); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
            style={{ background: 'var(--bg-hover)', border: '1px solid var(--border-dim)', borderRadius: 4, padding: '2px 8px', fontSize: 10, color: 'var(--text-2)', cursor: 'pointer' }}
          >
            {copied ? '✓' : t('settings:account.copy')}
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--border-dim)' }}>
        <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('settings:account.platformLabel')}</div>
        <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{navigator.platform || t('settings:account.platformUnknown')}</div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0' }}>
        <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('settings:account.agentVersionLabel')}</div>
        <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{version ? `v${version}` : '—'}</div>
      </div>

      <div style={{ marginTop: 20 }}>
        <div style={{ fontSize: 10, color: 'var(--text-2)', letterSpacing: 1, fontWeight: 600, marginBottom: 10, paddingBottom: 6, borderBottom: '1px solid var(--border-dim)', textTransform: 'uppercase' }}>{t('settings:account.sectionPassword')}</div>
        {status.managed_by_service ? (
          <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('home:serviceManaged')}</div>
        ) : (
          <button onClick={handleReset} style={{ background: 'var(--bg-hover)', border: '1px solid var(--border-dim)', borderRadius: 6, padding: '8px 16px', fontSize: 12, color: 'var(--text-1)', cursor: 'pointer' }}>
            {t('settings:account.generatePassword')}
          </button>
        )}
        {newPwd && (
          <div style={{ marginTop: 12, background: 'color-mix(in srgb, var(--accent) 12%, transparent)', border: '1px solid var(--accent)', borderRadius: 6, padding: 12 }}>
            <div style={{ fontSize: 10, color: 'var(--text-2)', marginBottom: 6 }}>{t('settings:account.newPasswordHint')}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <code style={{ flex: 1, fontSize: 13, color: 'var(--accent)', fontFamily: 'monospace' }}>{newPwd}</code>
              <button onClick={() => { navigator.clipboard.writeText(newPwd!); setNewPwd(null); }} style={{ background: 'var(--accent)', border: 'none', borderRadius: 4, padding: '5px 12px', fontSize: 11, color: 'var(--accent-ink)', fontWeight: 700, cursor: 'pointer' }}>{t('settings:account.copyAndClose')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
