import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isMac } from '../lib/platform';

/** What macOS lets others do here; `MacPermissions` in src-tauri. */
export interface MacPermissions {
  screen: boolean;
  control: boolean;
  /** The mouse and keyboard are allowed, but macOS only tells an app that is
   *  opened after that. */
  reopen: boolean;
  /** Asked for since the app was opened. */
  screen_asked?: boolean;
  control_asked?: boolean;
}

const EVERY_MS = 2_000;
/** Read again now, not at the next tick: something was just asked for. */
const REFRESH = 'pd-mac-permissions';

const same = (a: MacPermissions | null, b: MacPermissions) => a !== null
  && a.screen === b.screen && a.control === b.control && a.reopen === b.reopen
  && !!a.screen_asked === !!b.screen_asked && !!a.control_asked === !!b.control_asked;

/** Null on other systems, and until macOS answered. It is changed in System
 *  Settings, which tells nobody, so it is asked again while the window is in
 *  sight. */
export function useMacPermissions(): MacPermissions | null {
  const [now, setNow] = useState<MacPermissions | null>(null);
  useEffect(() => {
    if (!isMac) return;
    let gone = false;
    const read = () => {
      if (document.hidden) return;
      invoke<MacPermissions | null>('mac_permissions')
        .then((p) => { if (!gone && p) setNow(was => (same(was, p) ? was : p)); })
        .catch(() => {});
    };
    read();
    const timer = setInterval(read, EVERY_MS);
    window.addEventListener(REFRESH, read);
    return () => { gone = true; clearInterval(timer); window.removeEventListener(REFRESH, read); };
  }, []);
  return now;
}

/** What still keeps others from what the settings let them do. */
export function macHolds(now: MacPermissions | null, mayControl: boolean): boolean {
  return now !== null && (!now.screen || (mayControl && !now.control));
}

/** The first time in a run macOS asks, in its own window; after that its
 *  settings open where the answer is kept. */
export const allowOnMac = (what: 'screen' | 'control') =>
  invoke('mac_allow', { what }).finally(() => window.dispatchEvent(new Event(REFRESH)));

/** Closes the app and opens it again. */
export const reopenOnMac = () => invoke('reopen_app');
