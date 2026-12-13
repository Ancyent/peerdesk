import { useState, useCallback, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { useNotify } from '@pd/ui';
import { rememberAccess } from '../host/lastAccess';
import { canHost } from '../lib/platform';
import type { AppSettings } from '../types';
import { DEFAULT_SETTINGS } from '../types';

/** The phone app's backend keeps no settings file; its own storage does. */
const KEPT = 'pd-settings';
const load = async (): Promise<Partial<AppSettings>> =>
  canHost ? invoke<AppSettings>('get_settings') : JSON.parse(localStorage.getItem(KEPT) ?? '{}');
const save = async (settings: AppSettings) => {
  if (canHost) await invoke('save_settings', { settings });
  else localStorage.setItem(KEPT, JSON.stringify(settings));
};

export function useSettings() {
  const { t } = useTranslation();
  const { notify } = useNotify();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    load()
      .then((s) => {
        setSettings({ ...DEFAULT_SETTINGS, ...s });
        setLoaded(true);
      })
      .catch(() => {
        // A failed load silently falls back to DEFAULT_SETTINGS, which reads
        // to the user as "my settings were reset" -- and the next toggle
        // would then overwrite the real, persisted settings with those
        // defaults. Surface it instead (same failure shape BrandingPage's
        // load handler was fixed to surface, in web/src/pages/BrandingPage.tsx).
        notify.error(t('notify:settingsLoadFailed'));
        setLoaded(true);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const updateSetting = useCallback(
    <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
      setSettings((prev) => {
        if (key === 'access_mode' && value === 'no_incoming') rememberAccess(prev.access_mode);
        const next = { ...prev, [key]: value };
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          save(next).catch(() => {
            notify.error(t('notify:settingsSaveFailed'));
          });
        }, 500);
        return next;
      });
    },
    [notify, t]
  );

  return { settings, loaded, updateSetting };
}
