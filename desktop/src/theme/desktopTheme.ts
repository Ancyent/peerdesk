import { invoke as tauriInvoke } from '@tauri-apps/api/core';

/** The account's uploaded theme in the desktop window.
 *
 *  Rust fetches GET /theme.css?target=desktop from the configured server and
 *  caches it in the app data directory (src-tauri/src/theme_cache.rs); this
 *  module puts the text into a <style> element. Nothing here loads anything
 *  from the server origin itself, so the window's content security does not
 *  depend on it.
 *
 *  Cache-then-network: the cached copy is applied first, so the window starts
 *  in the account's look even offline; then a refresh replaces it if the
 *  server answers. If neither exists, nothing is injected and the bundled
 *  stylesheet (the built-in theme) is what shows.
 *
 *  The element goes at the end of <body>, later in document order than the
 *  bundled styles in <head>, so the theme's :root tokens win at equal
 *  specificity. */

export const THEME_STYLE_ID = 'pd-theme-desktop';

/** How often a running window checks for a newly activated theme. */
export const THEME_REFRESH_MS = 30 * 60 * 1000;

type Invoke = <T>(cmd: string) => Promise<T>;

function styleElement(): HTMLStyleElement {
  let el = document.getElementById(THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = THEME_STYLE_ID;
    document.body.appendChild(el);
  }
  return el;
}

function apply(css: string | null | undefined): void {
  if (typeof css !== 'string') return;
  const el = styleElement();
  // textContent, never innerHTML: the theme is CSS text and stays CSS text.
  if (el.textContent !== css) el.textContent = css;
}

/** Apply the cached theme, then refresh it from the server. Never throws: a
 *  failure at either step leaves whatever is already applied. */
export async function loadDesktopTheme(invoke: Invoke = tauriInvoke as Invoke): Promise<void> {
  try {
    apply(await invoke<string | null>('theme_css_cached'));
  } catch {
    // No cache, or not running under Tauri: the bundled look stays.
  }
  try {
    apply(await invoke<string | null>('theme_css_refresh'));
  } catch {
    // Offline or the server refused: keep the cached copy.
  }
}

/** Load now and re-check periodically. Returns a function that stops it. */
export function startDesktopTheme(invoke: Invoke = tauriInvoke as Invoke): () => void {
  void loadDesktopTheme(invoke);
  const timer = window.setInterval(() => { void loadDesktopTheme(invoke); }, THEME_REFRESH_MS);
  return () => window.clearInterval(timer);
}
