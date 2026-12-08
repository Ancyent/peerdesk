import { useTranslation } from 'react-i18next';
import type { AppSettings } from '../types';
import { Toggle } from '../components/Toggle';
import { RadioGroup } from '../components/RadioGroup';
import { TOOLBAR_POSITIONS, toToolbarPosition } from '../lib/toolbarPosition';

interface Props {
  settings: AppSettings;
  updateSetting: <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => void;
}

export function DisplaySettings({ settings, updateSetting }: Props) {
  const { t } = useTranslation('settings');
  return (
    <div style={{ padding: '20px 24px' }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 20 }}>{t('settings:display.title')}</div>
      <RadioGroup label={t('settings:display.imageQuality.label')} value={settings.image_quality} onChange={v => updateSetting('image_quality', v)}
        options={[
          { value: 'best', label: t('settings:display.imageQuality.best') },
          { value: 'balanced', label: t('settings:display.imageQuality.balanced') },
          { value: 'performance', label: t('settings:display.imageQuality.performance') },
        ]} />
      <RadioGroup label={t('settings:display.codec.label')} value={settings.codec} onChange={v => updateSetting('codec', v)}
        options={[
          { value: 'auto', label: t('settings:display.codec.auto') },
          { value: 'h264', label: t('settings:display.codec.h264') },
          { value: 'vp9', label: t('settings:display.codec.vp9') },
          { value: 'av1', label: t('settings:display.codec.av1') },
        ]} />
      <RadioGroup label={t('settings:display.viewMode.label')} value={settings.view_mode} onChange={v => updateSetting('view_mode', v)}
        options={[
          { value: 'fit', label: t('settings:display.viewMode.fit') },
          { value: 'original', label: t('settings:display.viewMode.original') },
          { value: 'stretch', label: t('settings:display.viewMode.stretch') },
        ]} />
      {/* Local to this device, like the language: applied to open sessions at once. */}
      <RadioGroup label={t('settings:display.toolbarPosition.label')} value={toToolbarPosition(settings.toolbar_position)} onChange={v => updateSetting('toolbar_position', v)}
        options={TOOLBAR_POSITIONS.map(p => ({ value: p, label: t(`settings:display.toolbarPosition.${p}`) }))} />
      <div style={{ borderTop: '1px solid var(--border-dim)', paddingTop: 16 }}>
        {([
          { key: 'show_remote_cursor' as const, label: t('settings:display.showRemoteCursor') },
          { key: 'hardware_acceleration' as const, label: t('settings:display.hardwareAcceleration') },
        ]).map((item, i) => (
          <div key={item.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: i === 0 ? '1px solid var(--border-dim)' : 'none' }}>
            <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{item.label}</div>
            <Toggle label={item.label} value={settings[item.key]} onChange={v => updateSetting(item.key, v)} />
          </div>
        ))}
      </div>
    </div>
  );
}
