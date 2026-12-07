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
      <div style={{ fontSize: 15, fontWeight: 600, color: '#e6edf3', marginBottom: 20 }}>{t('settings:account.title')}</div>

      <div style={{ fontSize: 10, color: '#b3bdca', letterSpacing: 1, fontWeight: 600, marginBottom: 10, paddingBottom: 6, borderBottom: '1px solid #21262d', textTransform: 'uppercase' }}>{t('settings:account.sectionDeviceInfo')}</div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: '1px solid #1c2128' }}>
        <div style={{ fontSize: 12, color: '#b3bdca' }}>{t('settings:account.peerIdLabel')}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ fontSize: 12, color: '#26c6da', fontFamily: 'monospace' }}>
            {status.peer_id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')}
          </div>
          <button
            onClick={() => { navigator.clipboard.writeText(status.peer_id); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
            style={{ background: '#21262d', border: '1px solid #30363d', borderRadius: 4, padding: '2px 8px', fontSize: 10, color: '#b3bdca', cursor: 'pointer' }}
          >
            {copied ? '✓' : t('settings:account.copy')}
          </button>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid #1c2128' }}>
        <div style={{ fontSize: 12, color: '#b3bdca' }}>{t('settings:account.platformLabel')}</div>
        <div style={{ fontSize: 12, color: '#e6ebf1' }}>{navigator.platform || t('settings:account.platformUnknown')}</div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0' }}>
        <div style={{ fontSize: 12, color: '#b3bdca' }}>{t('settings:account.agentVersionLabel')}</div>
        <div style={{ fontSize: 12, color: '#e6ebf1' }}>{version ? `v${version}` : '—'}</div>
      </div>

      <div style={{ marginTop: 20 }}>
        <div style={{ fontSize: 10, color: '#b3bdca', letterSpacing: 1, fontWeight: 600, marginBottom: 10, paddingBottom: 6, borderBottom: '1px solid #21262d', textTransform: 'uppercase' }}>{t('settings:account.sectionPassword')}</div>
        {status.managed_by_service ? (
          <div style={{ fontSize: 12, color: '#b3bdca' }}>{t('home:serviceManaged')}</div>
        ) : (
          <button onClick={handleReset} style={{ background: '#21262d', border: '1px solid #30363d', borderRadius: 6, padding: '8px 16px', fontSize: 12, color: '#e6ebf1', cursor: 'pointer' }}>
            {t('settings:account.generatePassword')}
          </button>
        )}
        {newPwd && (
          <div style={{ marginTop: 12, background: '#0a2a2e', border: '1px solid #26c6da', borderRadius: 6, padding: 12 }}>
            <div style={{ fontSize: 10, color: '#b3bdca', marginBottom: 6 }}>{t('settings:account.newPasswordHint')}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <code style={{ flex: 1, fontSize: 13, color: '#26c6da', fontFamily: 'monospace' }}>{newPwd}</code>
              <button onClick={() => { navigator.clipboard.writeText(newPwd!); setNewPwd(null); }} style={{ background: '#26c6da', border: 'none', borderRadius: 4, padding: '5px 12px', fontSize: 11, color: '#0d1117', fontWeight: 700, cursor: 'pointer' }}>{t('settings:account.copyAndClose')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
