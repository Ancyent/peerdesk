import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Button, Input, useNotify } from '@pd/ui';
import { useAgentContext, useSettingsContext } from '../context/AppContext';
import { ModeDropdown } from '../components/ModeDropdown';
import { RecentItem } from '../components/RecentItem';
import { SecurityCodeBanner } from '../components/SecurityCodeBanner';
import { CopyButton } from '../components/CopyButton';
import { StatusPill, approvalTone } from '../components/StatusPill';
import { COMPACT_BUTTON } from '../components/buttonSizes';
import { getRecents, addRecent } from '../lib/recents';
import { useConfirmPasswordReset } from '../settings/PermanentPassword';

interface Props {
  onConnect: (peerId: string) => void;
}

const fmt = (id: string) => id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');

export function HomeScreen({ onConnect }: Props) {
  const { t } = useTranslation('home');
  const { notify } = useNotify();
  const accessModeLabelId = useId();
  const { status, loading, start, refresh } = useAgentContext();
  const { settings, updateSetting } = useSettingsContext();
  const [connectId, setConnectId] = useState('');
  const [newPwd, setNewPwd] = useState<string | null>(null);
  const [securityCode, setSecurityCode] = useState<string | null>(null);
  const [showPwd, setShowPwd] = useState(false);
  const [recents, setRecents] = useState(() => getRecents());
  const confirmReset = useConfirmPasswordReset(status);

  const handleConnect = (peerId: string) => {
    setRecents(addRecent(peerId));
    onConnect(peerId);
  };

  const denied = status.approval_status === 'denied';
  // Windows: the installed PeerDesk service hosts this machine; the app only
  // shows its identity. The password is the administrator's, so no reset.
  const managed = status.managed_by_service;

  const handleResetPwd = async () => {
    if (!(await confirmReset())) return;
    try {
      // reset_password restarts the host itself, so it re-registers with the
      // new password (the server drops the old one).
      setNewPwd(await invoke<string>('reset_password'));
      refresh();
    } catch (e) {
      notify.error(t('notify:passwordResetFailed'), { detail: String(e) });
    }
  };

  const cleanId = connectId.replace(/\s/g, '');

  return (
    <div style={{ flex: 1, display: 'flex', gap: 12, padding: 16, overflow: 'hidden' }}>
      {/* Left: This Device */}
      <div style={{ flex: 1, background: 'var(--bg-surface)', borderRadius: 10, padding: 18, border: '1px solid var(--border-dim)', overflow: 'auto' }}>
        <div style={{ fontSize: 9, color: 'var(--text-3)', letterSpacing: 2, fontWeight: 700, marginBottom: 14, textTransform: 'uppercase' }}>
          {t('home:thisDevice.title')}
        </div>

        {status.peer_id || managed ? (
          <>
            {status.peer_id && (
              <div style={{ fontSize: 26, fontWeight: 700, color: 'var(--accent)', letterSpacing: 4, fontFamily: 'monospace', marginBottom: 14 }}>
                {fmt(status.peer_id)}
              </div>
            )}

            <div style={{ fontSize: 10, color: 'var(--text-3)', marginBottom: 5 }}>{t('home:thisDevice.password')}</div>
            {managed ? (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('home:serviceManaged')}</div>
                {managed === 'stopped' && (
                  <div style={{ fontSize: 12, color: 'var(--yellow)', marginTop: 6 }}>{t('home:serviceStopped')}</div>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 14 }}>
                {status.password ? (
                  <div style={{ fontSize: 18, color: 'var(--accent)', letterSpacing: 2, flex: 1, fontFamily: 'monospace', fontWeight: 600 }}>
                    {showPwd ? status.password : '•'.repeat(status.password.length)}
                  </div>
                ) : (
                  <div style={{ fontSize: 13, color: 'var(--text-2)', flex: 1 }}>{t('home:thisDevice.passwordHidden')}</div>
                )}
                {status.password && (
                  <Button
                    variant="icon"
                    onClick={() => setShowPwd((v) => !v)}
                    title={showPwd ? t('home:thisDevice.hide') : t('home:thisDevice.show')}
                    aria-label={showPwd ? t('home:thisDevice.hide') : t('home:thisDevice.show')}
                  >
                    {showPwd ? (
                      <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" /><line x1="1" y1="1" x2="23" y2="23" /></svg>
                    ) : (
                      <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" /><circle cx="12" cy="12" r="3" /></svg>
                    )}
                  </Button>
                )}
                {status.password && (
                  <CopyButton
                    variant="icon"
                    text={status.password}
                    label={t('home:thisDevice.copyPassword')}
                    title={t('home:thisDevice.copyPassword')}
                  >
                    <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
                  </CopyButton>
                )}
                {/* Destructive: the old password stops working. Red, so it
                    does not read as a sibling of copy. */}
                <Button
                  variant="icon"
                  onClick={handleResetPwd}
                  title={t('home:thisDevice.resetPassword')}
                  aria-label={t('home:thisDevice.resetPassword')}
                  style={{ color: 'var(--red)' }}
                >
                  <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M23 4v6h-6" /><path d="M1 20v-6h6" /><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" /></svg>
                </Button>
              </div>
            )}

            {newPwd && (
              <div style={{ background: 'color-mix(in srgb, var(--accent) 12%, transparent)', border: '1px solid var(--accent)', borderRadius: 6, padding: 10, marginBottom: 12 }}>
                <div style={{ fontSize: 10, color: 'var(--text-2)', marginBottom: 4 }}>{t('home:thisDevice.newPassword')}</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <code style={{ flex: 1, fontSize: 12, color: 'var(--accent)', fontFamily: 'monospace' }}>{newPwd}</code>
                  <CopyButton
                    variant="primary"
                    text={newPwd}
                    label={t('home:thisDevice.copy')}
                    style={COMPACT_BUTTON}
                    feedback="toast"
                    onCopied={() => setNewPwd(null)}
                  />
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
              {status.approval_status !== 'standalone' && (
                <StatusPill tone={approvalTone(status.approval_status)} dot>
                  {denied ? t('home:thisDevice.status.denied') : status.approval_status === 'pending' ? t('home:thisDevice.status.pending') : t('home:thisDevice.status.approved')}
                </StatusPill>
              )}
              {status.server_url && (
                <StatusPill tone="accent">{status.server_url.replace(/^https?:\/\//, '')}</StatusPill>
              )}
            </div>

            {securityCode && (
              <SecurityCodeBanner code={securityCode} onDismiss={() => setSecurityCode(null)} />
            )}

            {/* A host setting, like the permission toggles: the service does not read it. */}
            {!managed && (
              <>
                <div id={accessModeLabelId} style={{ fontSize: 10, color: 'var(--text-3)', marginBottom: 5 }}>{t('home:thisDevice.accessMode')}</div>
                <ModeDropdown labelledBy={accessModeLabelId} value={settings.access_mode} onChange={(m) => updateSetting('access_mode', m)} />
              </>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('home:thisDevice.agentNotRunning')}</div>
            <Button onClick={start} loading={loading} style={{ width: '100%' }}>
              {t('home:thisDevice.startAgent')}
            </Button>
          </div>
        )}
      </div>

      {/* Right: Connect to Remote */}
      <div style={{ flex: 1, background: 'var(--bg-surface)', borderRadius: 10, padding: 18, border: '1px solid var(--border-dim)', overflow: 'auto' }}>
        <div style={{ fontSize: 9, color: 'var(--text-3)', letterSpacing: 2, fontWeight: 700, marginBottom: 14, textTransform: 'uppercase' }}>
          {t('home:connect.title')}
        </div>

        <div style={{ marginBottom: 8 }}>
          <Input
            label={t('home:connect.idLabel')}
            value={connectId}
            onChange={setConnectId}
            onKeyDown={e => { if (e.key === 'Enter' && cleanId.length === 9) handleConnect(cleanId); }}
            placeholder={t('home:connect.placeholder')}
          />
        </div>
        <Button
          onClick={() => handleConnect(cleanId)}
          disabled={cleanId.length !== 9}
          style={{ width: '100%', marginBottom: 16 }}
        >
          {t('home:connect.button')}
        </Button>

        <div style={{ fontSize: 9, color: 'var(--text-3)', letterSpacing: 2, marginBottom: 8, textTransform: 'uppercase' }}>{t('home:recent.title')}</div>
        {recents.length === 0 ? (
          <div style={{ fontSize: 11, color: 'var(--text-3)', padding: '10px 0', textAlign: 'center' }}>
            {t('home:recent.empty')}
          </div>
        ) : (
          recents.map(r => (
            <RecentItem key={r.peerId} peerId={r.peerId} onConnect={handleConnect} />
          ))
        )}
      </div>
    </div>
  );
}
