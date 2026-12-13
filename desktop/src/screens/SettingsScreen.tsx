import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { Icon, type IconName } from '../components/home/Icon';
import { useAgentContext, useSettingsContext } from '../context/AppContext';
import { canHost } from '../lib/platform';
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

  if (!loaded) return null;
  const props = { settings, updateSetting, status };

  return (
    <div
      data-pd-settings
      onKeyDown={e => {
        // Not from a dialog over this page: those hear Esc too, as React sees it.
        const here = e.currentTarget.contains(e.target as Node) && !(e.target instanceof HTMLSelectElement);
        if (e.key === 'Escape' && here && !e.defaultPrevented) onBack();
      }}
    >
      <header data-pd-settings-top>
        <div>
          <Button variant="icon" onClick={onBack} title={t('common:back')} aria-label={t('common:back')}><Icon name="back" /></Button>
          <h1>{t('settings:title')}</h1>
        </div>
        <nav data-pd-settings-tabs aria-label={t('settings:pages')}>
          {PAGES.filter(([id]) => id !== 'access' || canHost).map(([id, icon]) => (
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
