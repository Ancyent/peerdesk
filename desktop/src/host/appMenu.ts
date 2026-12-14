import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { isMac } from '../lib/platform';

/** `AppMenu` in src-tauri/src/windows.rs. */
const WORDS = [
  'about', 'settings', 'services', 'hide', 'hideOthers', 'showAll', 'quit',
  'edit', 'undo', 'redo', 'cut', 'copy', 'paste', 'selectAll',
  'window', 'open', 'minimize', 'zoom', 'fullScreen', 'close',
] as const;

/** The menu at the top of a Mac's screen, in the language of the app. What is
 *  picked from it comes back like the tray's (trayMenu.ts). */
export function useAppMenu() {
  const { t, i18n } = useTranslation('app');
  const language = i18n.language;
  useEffect(() => {
    if (!isMac) return;
    const words = Object.fromEntries(WORDS.map(w => [w, t(`app:menu.${w}`, { name: '{name}' })]));
    // Silent: the English menu that is there works the same.
    invoke('set_app_menu', { words }).catch(() => {});
  }, [t, language]);
}
