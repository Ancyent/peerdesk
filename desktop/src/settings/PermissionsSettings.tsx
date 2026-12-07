import { useTranslation } from 'react-i18next';
import type { AgentStatus, AppSettings } from '../types';
import { Toggle } from '../components/Toggle';

interface Props {
  settings: AppSettings;
  updateSetting: <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;
  /** Set when the Windows service hosts this machine: these per-user toggles
   *  would not govern it, so none are offered. */
  managedByService?: AgentStatus['managed_by_service'];
}

export function PermissionsSettings({ settings, updateSetting, managedByService = null }: Props) {
  const { t } = useTranslation('settings');

  // Only toggles that govern something are offered. `allow_remote_restart` and
  // `block_user_input` are gone: nothing implements them, so a control for them
  // is a promise the product cannot keep. Their config fields survive, so
  // settings files written by older builds still parse.
  const PERMS: { key: keyof AppSettings; label: string; desc?: string; pending?: boolean }[] = [
    { key: 'allow_keyboard_mouse', label: t('settings:permissions.items.keyboardMouse.label'), desc: t('settings:permissions.items.keyboardMouse.desc') },
    { key: 'allow_clipboard', label: t('settings:permissions.items.clipboard.label'), desc: t('settings:permissions.items.clipboard.desc') },
    { key: 'allow_file_transfer', label: t('settings:permissions.items.fileTransfer.label') },
    { key: 'allow_audio', label: t('settings:permissions.items.audio.label'), pending: true },
    { key: 'allow_terminal', label: t('settings:permissions.items.terminal.label'), desc: t('settings:permissions.items.terminal.desc') },
  ];

  return (
    <div style={{ padding: '20px 24px' }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: '#e6edf3', marginBottom: 20 }}>{t('settings:permissions.title')}</div>
      <div style={{ fontSize: 10, color: '#b3bdca', letterSpacing: 1, fontWeight: 600, marginBottom: 10, paddingBottom: 6, borderBottom: '1px solid #21262d', textTransform: 'uppercase' }}>
        {t('settings:permissions.sectionTitle')}
      </div>
      {managedByService ? (
        <div style={{ fontSize: 12, color: '#b3bdca', padding: '10px 0' }}>{t('home:serviceManaged')}</div>
      ) : PERMS.map((p, i) => (
        <div key={String(p.key)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 0', borderBottom: i < PERMS.length - 1 ? '1px solid #1c2128' : 'none' }}>
          <div>
            <div style={{ fontSize: 12, color: p.pending ? '#7d8590' : '#e6ebf1' }}>{p.label}</div>
            {p.desc && <div style={{ fontSize: 10, color: '#b3bdca', marginTop: 2 }}>{p.desc}</div>}
            {p.pending && <div style={{ fontSize: 10, color: '#7d8590', marginTop: 2 }}>{t('settings:permissions.notYetActive')}</div>}
          </div>
          <Toggle
            value={settings[p.key] as boolean}
            disabled={p.pending}
            onChange={v => updateSetting(p.key, v as AppSettings[typeof p.key])}
          />
        </div>
      ))}
    </div>
  );
}
