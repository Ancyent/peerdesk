import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { Icon, type IconName } from '@pd/machines';
import { useAgentContext, useSettingsContext } from '../context/AppContext';
import { MAC_BUTTONS, useMacButtons } from '../components/macButtons';
import { canHost, isMac } from '../lib/platform';
import { AccessSettings } from '../settings/AccessSettings';
import { AccountSettings } from '../settings/AccountSettings';
import { AdvancedSettings } from '../settings/AdvancedSettings';
import { GeneralSettings } from '../settings/GeneralSettings';
import { SessionsSettings } from '../settings/SessionsSettings';
import { useSettingsStyles } from '../settings/ui';

export type SettingsPage = 'general' | 'access' | 'sessions' | 'account' | 'advanced';

const PAGES: ReadonlyArray<readonly [SettingsPage, IconName]> = [
  ['general', 'settings'], ['access', 'shield'], ['sessions', 'screen'], ['account', 'person'], ['advanced', 'wrench'],
];

interface Props {
  onBack: () => void;
  onSignIn: () => void;
  initialPage?: SettingsPage;
}

export function SettingsScreen({ onBack, onSignIn, initialPage = 'general' }: Props) {
  const [active, setActive] = useState(initialPage);
  const { settings, loaded, updateSetting } = useSettingsContext();
  const { status, refresh } = useAgentContext();
  const { t } = useTranslation(['settings', 'common']);
  useSettingsStyles();
  const macButtons = useMacButtons();
  const drag = isMac ? { 'data-tauri-drag-region': true } : undefined;

  if (!loaded) return null;
  const props = { settings, updateSetting, status };

  // All on one page: a phone has the height for it, not the width for pages.
  if (!canHost) {
    return (
      <div data-pd-settings data-pd-phone-page>
        <header data-pd-phone-head>
          <button type="button" data-pd-tap onClick={onBack} aria-label={t('common:back')}><Icon name="back" size={24} /></button>
          <h1 tabIndex={-1}>{t('settings:title')}</h1>
        </header>
        <main data-pd-settings-page>
          <AccountSettings onSignIn={onSignIn} />
          <SessionsSettings {...props} />
          <GeneralSettings {...props} />
          <details>
            <summary>{t('settings:page.advanced')}</summary>
            <div><AdvancedSettings {...props} /></div>
          </details>
        </main>
      </div>
    );
  }

  return (
    <div
      data-pd-settings
      onKeyDown={e => {
        // Not from a dialog over this page: those hear Esc too, as React sees it.
        const here = e.currentTarget.contains(e.target as Node) && !(e.target instanceof HTMLSelectElement);
        if (e.key === 'Escape' && here && !e.defaultPrevented) onBack();
      }}
    >
      <header data-pd-settings-top {...drag}>
        <div {...drag} style={macButtons ? { paddingLeft: MAC_BUTTONS - 12 } : undefined}>
          <Button variant="icon" onClick={onBack} title={t('common:back')} aria-label={t('common:back')}><Icon name="back" /></Button>
          <h1 {...drag}>{t('settings:title')}</h1>
        </div>
        <nav data-pd-settings-tabs aria-label={t('settings:pages')}>
          {PAGES.map(([id, icon]) => (
            <button key={id} type="button" aria-current={active === id ? 'page' : undefined} onClick={() => setActive(id)}>
              <Icon name={icon} size={19} />{t(`settings:page.${id}`)}
            </button>
          ))}
        </nav>
      </header>
      {/* A new page starts at its top. */}
      <div key={active} data-pd-settings-body>
        <div data-pd-settings-page>
          {active === 'general' && <GeneralSettings {...props} />}
          {active === 'access' && <AccessSettings {...props} onPasswordChanged={refresh} />}
          {active === 'sessions' && <SessionsSettings {...props} />}
          {active === 'account' && <AccountSettings onSignIn={onSignIn} />}
          {active === 'advanced' && <AdvancedSettings {...props} />}
        </div>
      </div>
    </div>
  );
}
