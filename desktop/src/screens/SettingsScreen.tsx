import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAgentContext, useSettingsContext } from '../context/AppContext';
import { AccessSettings } from '../settings/AccessSettings';
import { NetworkSettings } from '../settings/NetworkSettings';
import { PermissionsSettings, profileInUseFor } from '../settings/PermissionsSettings';
import { DisplaySettings } from '../settings/DisplaySettings';
import { GeneralSettings } from '../settings/GeneralSettings';
import { AccountSettings } from '../settings/AccountSettings';

type Page = 'general' | 'network' | 'access' | 'permissions' | 'display' | 'account';
interface Props { onBack: () => void; }

export function SettingsScreen({ onBack }: Props) {
  const [active, setActive] = useState<Page>('access');
  const { settings, loaded, updateSetting } = useSettingsContext();
  const { status, refresh } = useAgentContext();
  const { t } = useTranslation(['settings', 'common']);

  if (!loaded) return null;

  const NAV = [
    { group: t('settings:nav.groups.application'), items: [
      { id: 'general' as Page, icon: '⚙', label: t('settings:nav.items.general') },
      { id: 'network' as Page, icon: '🌐', label: t('settings:nav.items.network') },
    ] },
    { group: t('settings:nav.groups.security'), items: [
      { id: 'access' as Page, icon: '🔒', label: t('settings:nav.items.access') },
      { id: 'permissions' as Page, icon: '🛡', label: t('settings:nav.items.permissions') },
    ] },
    { group: t('settings:nav.groups.session'), items: [
      { id: 'display' as Page, icon: '🖥', label: t('settings:nav.items.display') },
    ] },
    { group: t('settings:nav.groups.account'), items: [
      { id: 'account' as Page, icon: '👤', label: t('settings:nav.items.account') },
    ] },
  ];

  const content = () => {
    switch (active) {
      case 'access': return <AccessSettings settings={settings} updateSetting={updateSetting} managedByService={status.managed_by_service} password={status.password} passwordSet={status.password_set} onPasswordChanged={refresh} />;
      case 'network': return <NetworkSettings />;
      case 'permissions': return <PermissionsSettings settings={settings} updateSetting={updateSetting} managedByService={status.managed_by_service} profileInUse={profileInUseFor(status.password, status.password_set)} />;
      case 'display': return <DisplaySettings settings={settings} updateSetting={updateSetting} />;
      case 'general': return <GeneralSettings settings={settings} updateSetting={updateSetting} />;
      case 'account': return <AccountSettings />;
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--bg-base)', fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif', color: 'var(--text-1)' }}>
      <div style={{ background: 'var(--bg-surface)', padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 7, borderBottom: '1px solid var(--border-dim)' }}>
        <button onClick={onBack} style={{ background: 'none', border: 'none', color: 'var(--text-2)', cursor: 'pointer', fontSize: 13, marginLeft: 4 }}>← {t('common:back')}</button>
        <div style={{ flex: 1, textAlign: 'center', fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>{t('settings:chrome.title')}</div>
      </div>
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        <div style={{ width: 158, background: 'var(--bg-surface)', borderRight: '1px solid var(--border-dim)', padding: '10px 0', overflowY: 'auto', flexShrink: 0 }}>
          {NAV.map(g => (
            <div key={g.group}>
              <div style={{ padding: '8px 14px 4px', fontSize: 9, color: 'var(--text-3)', letterSpacing: 1.5, fontWeight: 700, textTransform: 'uppercase' }}>{g.group}</div>
              {g.items.map(item => (
                <div key={item.id} onClick={() => setActive(item.id)}
                  style={{ padding: '6px 14px', paddingLeft: active === item.id ? 12 : 14, fontSize: 11, color: active === item.id ? 'var(--accent)' : 'var(--text-2)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 7, background: active === item.id ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent', borderLeft: active === item.id ? '2px solid var(--accent)' : '2px solid transparent' }}
                  onMouseEnter={e => { if (active !== item.id) { e.currentTarget.style.background = 'var(--bg-hover)'; e.currentTarget.style.color = 'var(--text-1)'; } }}
                  onMouseLeave={e => { if (active !== item.id) { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = 'var(--text-2)'; } }}
                >
                  {item.icon} {item.label}
                </div>
              ))}
            </div>
          ))}
        </div>
        <div style={{ flex: 1, overflowY: 'auto' }}>{content()}</div>
      </div>
    </div>
  );
}
