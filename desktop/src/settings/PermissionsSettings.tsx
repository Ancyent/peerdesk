import { useTranslation } from 'react-i18next';
import type { AgentStatus, AppSettings, PermissionProfile, PermissionToggles } from '../types';
import { Toggle } from '../components/Toggle';

interface Props {
  settings: AppSettings;
  updateSetting: <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;
  /** Set when the Windows service hosts this machine: these per-user toggles
   *  would not govern it, so none are offered. */
  managedByService?: AgentStatus['managed_by_service'];
  /** The profile this host's sessions run under right now, if known. */
  profileInUse?: PermissionProfile | null;
}

/** Which profile the host's current password selects. Mirrors the agent's
 *  rule (`select_profile` in agent/src/permissions.rs): the generated password
 *  shown on the home screen means attended, a password that is set but never
 *  shown means unattended. Null when the app cannot tell. */
export function profileInUseFor(
  password: AgentStatus['password'],
  passwordSet: AgentStatus['password_set'],
): PermissionProfile | null {
  if (password) return 'attended';
  if (passwordSet) return 'unattended';
  return null;
}

type Row = {
  /** A permission both profiles carry, or audio, which only the flat
   *  (unattended) settings have and nothing enforces yet. */
  key: keyof PermissionToggles | 'allow_audio';
  label: string;
  desc?: string;
  pending?: boolean;
};

const PROFILES: PermissionProfile[] = ['attended', 'unattended'];

export function PermissionsSettings({ settings, updateSetting, managedByService = null, profileInUse = null }: Props) {
  const { t } = useTranslation('settings');

  // Only toggles that govern something are offered. `allow_remote_restart` and
  // `block_user_input` are gone: nothing implements them, so a control for them
  // is a promise the product cannot keep. Their config fields survive, so
  // settings files written by older builds still parse.
  const ROWS: Row[] = [
    { key: 'allow_keyboard_mouse', label: t('settings:permissions.items.keyboardMouse.label'), desc: t('settings:permissions.items.keyboardMouse.desc') },
    { key: 'allow_clipboard', label: t('settings:permissions.items.clipboard.label'), desc: t('settings:permissions.items.clipboard.desc') },
    { key: 'allow_file_transfer', label: t('settings:permissions.items.fileTransfer.label') },
    { key: 'allow_audio', label: t('settings:permissions.items.audio.label'), pending: true },
    { key: 'allow_terminal', label: t('settings:permissions.items.terminal.label'), desc: t('settings:permissions.items.terminal.desc') },
  ];

  // The attended profile lives in `attended_permissions`; the unattended one
  // is the flat `allow_*` keys (see `AppSettings` in agent/src/config.rs).
  const valueOf = (profile: PermissionProfile, key: Row['key']): boolean => {
    if (profile === 'unattended') return settings[key];
    return key === 'allow_audio' ? false : settings.attended_permissions[key];
  };
  const setValue = (profile: PermissionProfile, key: Row['key'], v: boolean) => {
    if (profile === 'unattended') {
      updateSetting(key, v);
    } else if (key !== 'allow_audio') {
      updateSetting('attended_permissions', { ...settings.attended_permissions, [key]: v });
    }
  };

  const sectionTitle = { fontSize: 10, color: '#b3bdca', letterSpacing: 1, fontWeight: 600, marginBottom: 10, paddingBottom: 6, borderBottom: '1px solid #21262d', textTransform: 'uppercase' as const };
  const toggleColumn = { width: 92, display: 'flex', justifyContent: 'center', flexShrink: 0 };

  return (
    <div style={{ padding: '20px 24px' }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: '#e6edf3', marginBottom: 20 }}>{t('settings:permissions.title')}</div>
      {managedByService ? (
        <>
          <div style={sectionTitle}>{t('settings:permissions.sectionTitle')}</div>
          <div style={{ fontSize: 12, color: '#b3bdca', padding: '10px 0' }}>{t('home:serviceManaged')}</div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 12, color: '#b3bdca', marginBottom: 14, lineHeight: 1.5 }}>{t('settings:permissions.intro')}</div>

          <div style={{ display: 'flex', gap: 10, marginBottom: 20, flexWrap: 'wrap' }}>
            {PROFILES.map(p => (
              <div
                key={p}
                data-profile={p}
                style={{
                  flex: '1 1 200px', padding: '10px 12px', borderRadius: 8,
                  border: `1px solid ${profileInUse === p ? '#26c6da' : '#30363d'}`,
                  background: '#161b22',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: '#e6ebf1' }}>{t(`settings:permissions.profiles.${p}.name`)}</div>
                  {profileInUse === p && (
                    <div style={{ fontSize: 9, fontWeight: 700, color: '#0d1117', background: '#26c6da', borderRadius: 4, padding: '1px 6px', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                      {t('settings:permissions.inUse')}
                    </div>
                  )}
                </div>
                <div style={{ fontSize: 10, color: '#b3bdca', lineHeight: 1.5 }}>{t(`settings:permissions.profiles.${p}.when`)}</div>
              </div>
            ))}
          </div>

          <div style={{ ...sectionTitle, display: 'flex', alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>{t('settings:permissions.sectionTitle')}</div>
            {PROFILES.map(p => (
              <div key={p} style={{ ...toggleColumn, textAlign: 'center' }}>{t(`settings:permissions.profiles.${p}.name`)}</div>
            ))}
          </div>
          {ROWS.map((r, i) => (
            <div key={r.key} style={{ display: 'flex', alignItems: 'center', padding: '10px 0', borderBottom: i < ROWS.length - 1 ? '1px solid #1c2128' : 'none' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, color: r.pending ? '#7d8590' : '#e6ebf1' }}>{r.label}</div>
                {r.desc && <div style={{ fontSize: 10, color: '#b3bdca', marginTop: 2 }}>{r.desc}</div>}
                {r.pending && <div style={{ fontSize: 10, color: '#7d8590', marginTop: 2 }}>{t('settings:permissions.notYetActive')}</div>}
              </div>
              {PROFILES.map(p => (
                <div key={p} style={toggleColumn}>
                  <Toggle
                    label={`${r.label} (${t(`settings:permissions.profiles.${p}.name`)})`}
                    value={valueOf(p, r.key)}
                    disabled={r.pending}
                    onChange={v => setValue(p, r.key, v)}
                  />
                </div>
              ))}
            </div>
          ))}
          <div style={{ fontSize: 10, color: '#7d8590', marginTop: 12, lineHeight: 1.5 }}>{t('settings:permissions.accessModeNote')}</div>
        </>
      )}
    </div>
  );
}
