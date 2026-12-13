import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, type Theme } from '@pd/ui';
import i18n from '../i18n';
import { SUPPORTED_LANGUAGES, LANGUAGE_NAMES } from '../i18n/languages';
import { canHost } from '../lib/platform';
import { useUpdate } from '../update/UpdateManager';
import { chooseAppearance, currentAppearance } from '../theme/appearance';
import type { PageProps } from './AccessSettings';
import { ChoiceRow, Group, ROW_BUTTON, Row, SwitchRow } from './ui';

const THEMES: readonly Theme[] = ['system', 'light', 'dark'];

export function GeneralSettings({ settings, updateSetting }: Omit<PageProps, 'status'>) {
  const { t } = useTranslation('settings');
  const update = useUpdate();
  const [theme, setTheme] = useState<Theme>(currentAppearance);
  const checking = update.status === 'checking';

  return (
    <>
      {canHost && (
        <Group>
          <SwitchRow
            label={t('settings:general.atLogin')} note={t(settings.minimize_to_tray ? 'settings:general.atLoginNote' : 'settings:general.atLoginWindow')}
            value={settings.start_on_boot} onChange={v => updateSetting('start_on_boot', v)}
          />
          <SwitchRow
            label={t('settings:general.tray')} note={t('settings:general.trayNote')}
            value={settings.minimize_to_tray} onChange={v => updateSetting('minimize_to_tray', v)}
          />
        </Group>
      )}

      <Group>
        <ChoiceRow
          label={t('settings:general.appearance')} value={theme}
          options={THEMES.map(v => ({ value: v, label: t(`settings:general.${v}`) }))}
          onChange={v => { setTheme(v); chooseAppearance(v); }}
        />
        <ChoiceRow
          label={t('settings:general.language')} value={settings.language || i18n.language}
          options={SUPPORTED_LANGUAGES.map(v => ({ value: v as string, label: LANGUAGE_NAMES[v] }))}
          onChange={v => { updateSetting('language', v); void i18n.changeLanguage(v); }}
        />
      </Group>

      <Group>
        <SwitchRow
          label={t('settings:general.autoUpdate')} note={t('settings:general.autoUpdateNote')}
          value={settings.auto_update} onChange={v => updateSetting('auto_update', v)}
        />
        <Row
          label={<span role="status" style={{ color: 'var(--text-2)' }}>
            {checking ? t('settings:general.checking')
              : update.available ? t('settings:general.updateReady', { version: update.latest })
                : update.status === 'error' ? t('settings:general.checkFailed')
                  : update.checked ? t('settings:general.upToDate', { version: update.current })
                    : t('settings:general.version', { version: update.current })}
          </span>}
        >
          <Button
            variant="secondary" loading={checking} style={ROW_BUTTON}
            onClick={() => { void (update.available && update.isAndroid ? update.openDownloadPage() : update.check(true)); }}
          >
            {t(update.available ? 'settings:general.updateDots' : 'settings:general.checkNow')}
          </Button>
        </Row>
      </Group>
    </>
  );
}
