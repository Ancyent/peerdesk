import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { useTranslation } from 'react-i18next';
import { useAgentContext } from '../context/AppContext';
import { useAuth } from '../auth/AuthContext';
import { Button, useNotify } from '@pd/ui';
import { useConfirmPasswordReset } from './PermanentPassword';
import { SectionTitle } from '../components/SectionTitle';
import { CopyButton } from '../components/CopyButton';
import { COMPACT_BUTTON } from '../components/buttonSizes';

export function AccountSettings() {
  const { status } = useAgentContext();
  const { user, signOut } = useAuth();
  const { t } = useTranslation('settings');
  const { notify } = useNotify();
  const [newPwd, setNewPwd] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [version, setVersion] = useState<string | null>(null);
  const confirmReset = useConfirmPasswordReset(status);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => setVersion(null));
  }, []);

  const handleReset = async () => {
    if (!(await confirmReset())) return;
    setResetting(true);
    try {
      setNewPwd(await invoke<string>('reset_password'));
    } catch (e) {
      notify.error(t('notify:passwordResetFailed'), { detail: String(e) });
    } finally {
      setResetting(false);
    }
  };

  return (
    <div style={{ padding: '20px 24px' }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 20 }}>{t('settings:account.title')}</div>

      {user && (
        <div style={{ marginBottom: 20 }}>
          <SectionTitle>{t('settings:account.sectionSignedIn')}</SectionTitle>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0' }}>
            <div style={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--text-1)', overflowWrap: 'anywhere' }}>
              {user.name ? `${user.name} (${user.email})` : user.email}
            </div>
            <Button variant="secondary" onClick={signOut} style={COMPACT_BUTTON}>{t('settings:account.signOut')}</Button>
          </div>
        </div>
      )}

      <SectionTitle>{t('settings:account.sectionDeviceInfo')}</SectionTitle>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: '1px solid var(--border-dim)' }}>
        <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('settings:account.peerIdLabel')}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{ fontSize: 12, color: 'var(--accent)', fontFamily: 'monospace' }}>
            {status.peer_id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')}
          </div>
          <CopyButton text={status.peer_id} label={t('settings:account.copy')} style={COMPACT_BUTTON} />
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
        <SectionTitle>{t('settings:account.sectionPassword')}</SectionTitle>
        {status.managed_by_service ? (
          <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('home:serviceManaged')}</div>
        ) : (
          <Button variant="secondary" loading={resetting} onClick={handleReset}>
            {t('settings:account.generatePassword')}
          </Button>
        )}
        {newPwd && (
          <div style={{ marginTop: 12, background: 'color-mix(in srgb, var(--accent) 12%, transparent)', border: '1px solid var(--accent)', borderRadius: 6, padding: 12 }}>
            <div style={{ fontSize: 10, color: 'var(--text-2)', marginBottom: 6 }}>{t('settings:account.newPasswordHint')}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <code style={{ flex: 1, fontSize: 13, color: 'var(--accent)', fontFamily: 'monospace' }}>{newPwd}</code>
              <CopyButton
                text={newPwd}
                label={t('settings:account.copyAndClose')}
                variant="primary"
                style={COMPACT_BUTTON}
                feedback="toast"
                onCopied={() => setNewPwd(null)}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
