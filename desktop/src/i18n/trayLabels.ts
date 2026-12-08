import { invoke } from '@tauri-apps/api/core';
import type { i18n as I18n } from 'i18next';

/** Keeps the system-tray menu in the UI language.
 *
 *  Rust builds the menu in English at startup; the strings live here, in the
 *  catalogs, so they are translated like everything else. `{name}` is passed
 *  through untouched and Rust fills in the compiled product name, so a
 *  branded build says "Show <its own name>". Failures are ignored: Android
 *  has no tray, and a missed retitle only leaves the English labels. */
export function syncTrayLabels(i18n: I18n): () => void {
  const apply = () => {
    invoke('set_tray_labels', {
      show: i18n.t('app:tray.show', { name: '{name}' }),
      quit: i18n.t('app:tray.quit'),
    }).catch(() => {});
  };
  apply();
  i18n.on('languageChanged', apply);
  return () => i18n.off('languageChanged', apply);
}
