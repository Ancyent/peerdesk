import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, styleOnce } from '@pd/ui';
import { COMPACT_BUTTON } from '../components/buttonSizes';
import { useAgentContext, useSettingsContext } from '../context/AppContext';
import { AccessSettings } from '../settings/AccessSettings';
import { NetworkSettings } from '../settings/NetworkSettings';
import { PermissionsSettings, profileInUseFor } from '../settings/PermissionsSettings';
import { DisplaySettings } from '../settings/DisplaySettings';
import { GeneralSettings } from '../settings/GeneralSettings';
import { AccountSettings } from '../settings/AccountSettings';

/* Hover, focus and the active page live in a stylesheet rather than in mouse
 * handlers. The active item is marked by aria-current, so the styling and what
 * a screen reader hears cannot disagree. */
const NAV_CSS = `
[data-pd-settings-nav] {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 6px 14px;
  font: inherit;
  font-size: 11px;
  text-align: left;
  color: var(--text-2);
  background: transparent;
  border: none;
  border-left: 2px solid transparent;
  cursor: pointer;
}
[data-pd-settings-nav]:hover { background: var(--bg-hover); color: var(--text-1); }
[data-pd-settings-nav]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
[data-pd-settings-nav][aria-current='page'] {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-left-color: var(--accent);
}
`;

export type SettingsPage = 'general' | 'network' | 'access' | 'permissions' | 'display' | 'account';
interface Props {
  onBack: () => void;
  /** The page to open on; the menu's "Details" goes straight to Access. */
  initialPage?: SettingsPage;
}

export function SettingsScreen({ onBack, initialPage = 'access' }: Props) {
  const [active, setActive] = useState(initialPage);
  const { settings, loaded, updateSetting } = useSettingsContext();
  const { status, refresh } = useAgentContext();
  const { t } = useTranslation(['settings', 'common']);
  styleOnce('pd-desktop-settings-nav', NAV_CSS);

  if (!loaded) return null;

  const NAV = [
    { group: t('settings:nav.groups.application'), items: [
      { id: 'general' as SettingsPage, icon: '⚙', label: t('settings:nav.items.general') },
      { id: 'network' as SettingsPage, icon: '🌐', label: t('settings:nav.items.network') },
    ] },
    { group: t('settings:nav.groups.security'), items: [
      { id: 'access' as SettingsPage, icon: '🔒', label: t('settings:nav.items.access') },
      { id: 'permissions' as SettingsPage, icon: '🛡', label: t('settings:nav.items.permissions') },
    ] },
    { group: t('settings:nav.groups.session'), items: [
      { id: 'display' as SettingsPage, icon: '🖥', label: t('settings:nav.items.display') },
    ] },
    { group: t('settings:nav.groups.account'), items: [
      { id: 'account' as SettingsPage, icon: '👤', label: t('settings:nav.items.account') },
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
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: 'var(--bg-base)', fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif', color: 'var(--text-1)' }}>
      <div style={{ background: 'var(--bg-surface)', padding: '8px 14px', display: 'flex', alignItems: 'center', gap: 7, borderBottom: '1px solid var(--border-dim)' }}>
        <Button variant="ghost" onClick={onBack} style={{ ...COMPACT_BUTTON, marginLeft: 4 }}>← {t('common:back')}</Button>
        <div style={{ flex: 1, textAlign: 'center', fontSize: 12, color: 'var(--text-2)', fontWeight: 500 }}>{t('settings:chrome.title')}</div>
      </div>
      <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
        <nav aria-label={t('settings:nav.label')} style={{ width: 158, background: 'var(--bg-surface)', borderRight: '1px solid var(--border-dim)', padding: '10px 0', overflowY: 'auto', flexShrink: 0 }}>
          {NAV.map(g => (
            <div key={g.group}>
              <div style={{ padding: '8px 14px 4px', fontSize: 9, color: 'var(--text-3)', letterSpacing: 1.5, fontWeight: 700, textTransform: 'uppercase' }}>{g.group}</div>
              {g.items.map(item => (
                <button
                  key={item.id}
                  type="button"
                  data-pd-settings-nav
                  aria-current={active === item.id ? 'page' : undefined}
                  onClick={() => setActive(item.id)}
                >
                  <span aria-hidden>{item.icon}</span> {item.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div style={{ flex: 1, overflowY: 'auto' }}>{content()}</div>
      </div>
    </div>
  );
}
