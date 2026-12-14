import { applyTheme, setStoredTheme, THEME_STORAGE_KEY, type Theme } from '@pd/ui';

/** Light/dark choice for the desktop app.
 *
 *  Same storage key and values as the web app (shared/ui/theme.ts), with one
 *  difference: with nothing stored, desktop stays dark instead of following
 *  the OS. The desktop light palette is new (the screens only moved onto the
 *  theme tokens in v0.6.17), so a light-mode OS should not switch anyone to it
 *  before they pick it themselves. Changing DEFAULT_APPEARANCE to 'system'
 *  later reaches everyone who never chose, because the default is never
 *  written to storage. index.html carries an inline copy of this default for
 *  the first paint. */
export const DEFAULT_APPEARANCE: Theme = 'dark';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function isTheme(v: unknown): v is Theme {
  return v === 'dark' || v === 'light' || v === 'system';
}

export function currentAppearance(): Theme {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(raw) ? raw : DEFAULT_APPEARANCE;
  } catch {
    // Some embedded webviews throw on localStorage access.
    return DEFAULT_APPEARANCE;
  }
}

/** Applies the current choice and follows OS changes while it is 'system'.
 *  Returns an unsubscribe function. */
export function startAppearance(): () => void {
  applyTheme(currentAppearance());
  if (typeof window === 'undefined') return () => {};
  // Chosen in another window: the settings are only in the main one.
  const onStorage = (e: StorageEvent) => { if (e.key === THEME_STORAGE_KEY) applyTheme(currentAppearance()); };
  window.addEventListener('storage', onStorage);
  const stopSystem = followSystem();
  return () => { window.removeEventListener('storage', onStorage); stopSystem(); };
}

function followSystem(): () => void {
  if (!window.matchMedia) return () => {};
  const mq = window.matchMedia(DARK_QUERY);
  const onChange = () => {
    if (currentAppearance() === 'system') applyTheme('system');
  };
  // addEventListener on MediaQueryList is missing in older WebKitGTK.
  if (mq.addEventListener) {
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }
  mq.addListener(onChange);
  return () => mq.removeListener(onChange);
}

export function chooseAppearance(theme: Theme): void {
  setStoredTheme(theme);
  applyTheme(theme);
}
