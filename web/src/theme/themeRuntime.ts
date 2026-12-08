/** Loading the account's uploaded theme into the page.
 *
 *  index.html carries `<link id="pd-theme-css" href="/api/theme.css">` at the
 *  start of <body>, so it is render-blocking (no flash of the default look
 *  before a customer's own) and, being later in document order than every
 *  stylesheet in <head>, its :root tokens win over the app's own at equal
 *  specificity. This module only re-points that link: at the right API base
 *  once config.json is loaded, at the signed-in account, and at a fresh copy
 *  after an admin activates a theme.
 *
 *  The appViewer stylesheet is never part of the page; mountTargetTheme adds
 *  it while a session is open and removes it on exit, so in-session styles do
 *  not leak into the dashboard.
 *
 *  `?theme=off` in the address turns all of this off for the tab (kept in
 *  sessionStorage until a page is opened with `?theme=on`), for when a theme
 *  breaks the very page you would turn it off from. The inline script in
 *  index.html applies it before first paint; the functions here respect it.
 */
import { getConfig } from '../config';

export const THEME_LINK_ID = 'pd-theme-css';
export const THEME_OFF_KEY = 'pd-theme-off';

export type ThemeTarget = 'web' | 'appViewer';

function readOffFlag(): boolean {
  try {
    return sessionStorage.getItem(THEME_OFF_KEY) === '1';
  } catch {
    return false;
  }
}

/** True when the theme is switched off for this tab. The address wins over
 *  the stored flag, so `?theme=on` always brings it back. */
export function isThemeOff(search: string = window.location.search): boolean {
  const param = new URLSearchParams(search).get('theme');
  if (param === 'off') return true;
  if (param === 'on') return false;
  return readOffFlag();
}

/** Turn the theme off or on for this tab, and reload so the page is rebuilt
 *  from the start without (or with) it. */
export function setThemeOff(off: boolean): void {
  const url = new URL(window.location.href);
  url.searchParams.set('theme', off ? 'off' : 'on');
  window.location.assign(url.toString());
}

export function themeCssUrl(target: ThemeTarget, accountId?: string | null, bust?: string | number): string {
  const params = new URLSearchParams();
  if (target !== 'web') params.set('target', target);
  if (accountId) params.set('account', accountId);
  if (bust !== undefined) params.set('v', String(bust));
  const query = params.toString();
  return `${getConfig().apiUrl}/theme.css${query ? `?${query}` : ''}`;
}

let currentAccount: string | null = null;

/** Point the page's theme link at this account's theme. With `reload`, fetch
 *  it again even if nothing changed (after activating or reverting a theme). */
export function syncWebTheme(accountId: string | null, reload = false): void {
  currentAccount = accountId;
  const link = document.getElementById(THEME_LINK_ID) as HTMLLinkElement | null;
  if (!link) return;
  if (isThemeOff()) {
    link.remove();
    return;
  }
  const href = themeCssUrl('web', accountId, reload ? Date.now() : undefined);
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}

/** Re-fetch the current account's web theme, e.g. after activation. */
export function reloadWebTheme(): void {
  syncWebTheme(currentAccount, true);
}

/** Add a target's stylesheet for as long as the returned function is not
 *  called. Appended at the end of <body>, after the web theme. */
export function mountTargetTheme(target: ThemeTarget, accountId: string | null): () => void {
  if (isThemeOff()) return () => {};
  const id = `pd-theme-${target}`;
  document.getElementById(id)?.remove();
  const link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = themeCssUrl(target, accountId);
  document.body.appendChild(link);
  return () => link.remove();
}

/** An asset URL the API returned relative to its root (a theme logo), made
 *  absolute; data: URLs pass through untouched. */
export function apiAssetUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^(data:|https?:|blob:)/i.test(url)) return url;
  return `${getConfig().apiUrl}/${url.replace(/^\/+/, '')}`;
}
