import { useTranslation } from 'react-i18next';
import type { AgentStatus, AppSettings } from '../types';
import { Toggle } from '../components/Toggle';
import { PermanentPassword } from './PermanentPassword';

interface Props {
  settings: AppSettings;
  updateSetting: <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;
  /** Set when the Windows service hosts this machine: it does not read these
   *  per-user settings, so none are offered. */
  managedByService?: AgentStatus['managed_by_service'];
  /** Generated password shown on the home screen, if that one is in use. */
  password?: AgentStatus['password'];
  passwordSet?: AgentStatus['password_set'];
  /** Called after a new permanent password was applied. */
  onPasswordChanged?: () => void;
}

const SectionTitle = ({ children }: { children: string }) => (
  <div style={{ fontSize: 10, color: 'var(--text-2)', letterSpacing: 1, fontWeight: 600, marginBottom: 10, paddingBottom: 6, borderBottom: '1px solid var(--border-dim)', textTransform: 'uppercase' }}>{children}</div>
);

export function AccessSettings({
  settings, updateSetting, managedByService = null, password = null, passwordSet = null, onPasswordChanged,
}: Props) {
  const { t } = useTranslation('settings');

  const MODES = [
    { value: 'full' as const, label: t('settings:access.modes.full.label'), desc: t('settings:access.modes.full.desc') },
    { value: 'view_only' as const, label: t('settings:access.modes.viewOnly.label'), desc: t('settings:access.modes.viewOnly.desc') },
    { value: 'no_incoming' as const, label: t('settings:access.modes.noIncoming.label'), desc: t('settings:access.modes.noIncoming.desc') },
  ];

  const title = <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 20 }}>{t('settings:access.title')}</div>;

  const unattended = (
    <div>
      <SectionTitle>{t('settings:access.sectionUnattendedAccess')}</SectionTitle>
      <PermanentPassword
        visiblePassword={password}
        passwordSet={passwordSet}
        managedByService={managedByService}
        onChanged={onPasswordChanged}
      />
    </div>
  );

  if (managedByService) {
    return (
      <div style={{ padding: '20px 24px' }}>
        {title}
        <div style={{ fontSize: 12, color: 'var(--text-2)', padding: '10px 0', marginBottom: 10 }}>{t('home:serviceManaged')}</div>
        {unattended}
      </div>
    );
  }

  return (
    <div style={{ padding: '20px 24px' }}>
      {title}

      <div style={{ marginBottom: 20 }}>
        <SectionTitle>{t('settings:access.sectionAccessMode')}</SectionTitle>
        {MODES.map(m => (
          <div key={m.value} onClick={() => updateSetting('access_mode', m.value)} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 10, cursor: 'pointer' }}>
            <div style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${settings.access_mode === m.value ? 'var(--accent)' : 'var(--border-dim)'}`, background: settings.access_mode === m.value ? 'var(--accent)' : 'transparent', marginTop: 2, flexShrink: 0 }} />
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{m.label}</div>
              <div style={{ fontSize: 10, color: 'var(--text-2)', marginTop: 2 }}>{m.desc}</div>
            </div>
          </div>
        ))}
      </div>

      <div style={{ marginBottom: 20 }}>
        <SectionTitle>{t('settings:access.sectionIncomingRequests')}</SectionTitle>
        {([
          { key: 'show_approval_dialog' as const, label: t('settings:access.showApprovalDialog.label'), desc: t('settings:access.showApprovalDialog.desc') },
          { key: 'lock_screen_after_session' as const, label: t('settings:access.lockScreenAfterSession.label'), desc: '' },
        ] as const).map(item => (
          <div key={item.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border-dim)' }}>
            <div>
              <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{item.label}</div>
              {item.desc && <div style={{ fontSize: 10, color: 'var(--text-2)' }}>{item.desc}</div>}
            </div>
            <Toggle label={item.label} value={settings[item.key]} onChange={v => updateSetting(item.key, v)} />
          </div>
        ))}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' }}>
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{t('settings:access.autoDisconnect.label')}</div>
            <div style={{ fontSize: 10, color: 'var(--text-2)' }}>{t('settings:access.autoDisconnect.desc')}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {settings.auto_disconnect_minutes !== null && (
              <select value={settings.auto_disconnect_minutes ?? 10} onChange={e => updateSetting('auto_disconnect_minutes', Number(e.target.value))} style={{ background: 'var(--bg-hover)', border: '1px solid var(--border-dim)', borderRadius: 5, padding: '3px 6px', fontSize: 11, color: 'var(--text-1)' }}>
                {[5, 10, 15, 30].map(n => <option key={n} value={n}>{t('settings:access.autoDisconnect.minutes', { n })}</option>)}
              </select>
            )}
            <Toggle label={t('settings:access.autoDisconnect.label')} value={settings.auto_disconnect_minutes !== null} onChange={v => updateSetting('auto_disconnect_minutes', v ? 10 : null)} />
          </div>
        </div>
      </div>

      {unattended}
    </div>
  );
}
