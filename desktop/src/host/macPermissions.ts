import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isMac } from '../lib/platform';

/** What macOS lets others do here; `MacPermissions` in src-tauri. */
export interface MacPermissions { screen: boolean; control: boolean }

const EVERY_MS = 2_000;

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
        .then((p) => { if (!gone && p) setNow(was => (was?.screen === p.screen && was.control === p.control ? was : p)); })
        .catch(() => {});
    };
    read();
    const timer = setInterval(read, EVERY_MS);
    return () => { gone = true; clearInterval(timer); };
  }, []);
  return now;
}

/** Has macOS ask, and opens its settings where the answer is kept. */
export const allowOnMac = (what: keyof MacPermissions) => invoke('mac_allow', { what });
