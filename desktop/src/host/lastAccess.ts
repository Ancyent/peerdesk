import type { AppSettings } from '../types';

type Access = AppSettings['access_mode'];
const KEY = 'pd-last-access';

/** What access goes back to when it is switched on again from the tray. Kept
 *  across starts: someone who only let people watch must not find that the
 *  tray gives control. With nothing known, the narrower of the two. */
export function lastAccess(): Access {
  try { return localStorage.getItem(KEY) === 'full' ? 'full' : 'view_only'; } catch { return 'view_only'; }
}

export function rememberAccess(mode: Access): void {
  if (mode === 'no_incoming') return;
  try { localStorage.setItem(KEY, mode); } catch { /* only a default is lost */ }
}
