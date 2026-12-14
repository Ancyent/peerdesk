import { useTranslation } from 'react-i18next';
import { canHost, isMac } from '../lib/platform';
import type { PageProps } from './AccessSettings';
import { ChoiceRow, Group, SwitchRow } from '@pd/ui';

/** How this device opens other machines. */
export function SessionsSettings({ settings, updateSetting }: Omit<PageProps, 'status'>) {
  const { t } = useTranslation(['settings', 'viewer']);
  return (
    <Group>
      <ChoiceRow
        label={t('settings:sessions.picture')} note={t('settings:sessions.pictureNote')} value={settings.image_quality}
        options={[
          { value: 'best', label: t('viewer:picture.sharp') },
          { value: 'balanced', label: t('viewer:picture.balanced') },
          { value: 'performance', label: t('viewer:picture.fast') },
        ]}
        onChange={v => updateSetting('image_quality', v)}
      />
      {isMac && (
        <SwitchRow
          label={t('settings:sessions.cmdAsCtrl')} note={t('viewer:keys.cmdAsCtrlNote')} value={settings.cmd_as_ctrl}
          onChange={v => updateSetting('cmd_as_ctrl', v)}
        />
      )}
      {/* A phone has no window to make larger. */}
      {canHost && (
        <SwitchRow
          label={t('settings:sessions.fullScreen')} value={settings.open_sessions_full_screen}
          onChange={v => updateSetting('open_sessions_full_screen', v)}
        />
      )}
      <SwitchRow
        label={t('settings:sessions.sound')} note={t('settings:sessions.soundNote')} value={settings.play_sound}
        onChange={v => updateSetting('play_sound', v)}
      />
      {/* On a computer this is about who connects to it, under Access. */}
      {!canHost && (
        <SwitchRow
          label={t('settings:sessions.clipboard')} note={t('settings:sessions.clipboardNote')} value={settings.allow_clipboard}
          onChange={v => updateSetting('allow_clipboard', v)}
        />
      )}
    </Group>
  );
}
