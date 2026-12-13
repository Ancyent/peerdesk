/** The server's uploaded theme on a phone. Desktops fetch and keep it in Rust
 *  (src-tauri/src/theme_cache.rs), with the key their machine was set up with;
 *  a phone has neither, so the page does both. */
import { THEME_REFRESH_MS, loadDesktopTheme } from '../theme/desktopTheme';
import { getPhoneServer, onPhoneServer } from './server';
import { paintBars } from './shell';

const KEPT = 'pd-phone-theme';
/** As in theme_cache.rs. */
const MAX_BYTES = 4 * 1024 * 1024;

async function refresh(server: string): Promise<string | null> {
  const res = await fetch(`${server}/api/theme.css?target=desktop`);
  if (!res.ok || !res.headers.get('Content-Type')?.toLowerCase().startsWith('text/css')) return null;
  const css = await res.text();
  if (css.length > MAX_BYTES) return null;
  // Too large for the storage: it is fetched again at the next start.
  try { localStorage.setItem(KEPT, JSON.stringify({ server, css })); } catch { /* as above */ }
  return css;
}

/** Stands in for the two Rust commands. An empty theme takes away the one of
 *  another server. */
const ask = async (cmd: string): Promise<unknown> => {
  const server = getPhoneServer();
  if (!server) return '';
  if (cmd === 'theme_css_refresh') {
    const css = await refresh(server);
    return getPhoneServer() === server ? css : null;
  }
  const kept = JSON.parse(localStorage.getItem(KEPT) ?? 'null') as { server: string; css: string } | null;
  return kept?.server === server ? kept.css : '';
};
const invoke = ask as <T>(cmd: string) => Promise<T>;

export function startPhoneTheme(): void {
  const load = () => { void loadDesktopTheme(invoke).then(paintBars); };
  load();
  setInterval(load, THEME_REFRESH_MS);
  onPhoneServer(load);
}
