import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isMac } from '../lib/platform';

/** Room for close, minimize and zoom, which macOS draws over the top left
 *  corner (`trafficLightPosition` in src-tauri/tauri.macos.conf.json): their
 *  middle is 24 px from the top, as in a bar of BAR height. */
export const MAC_BUTTONS = 86;
export const MAC_BAR = 48;

/** Whether they are there now: not in full screen, and never elsewhere. */
export function useMacButtons(): boolean {
  const [there, setThere] = useState(isMac);
  useEffect(() => {
    if (!isMac) return;
    const own = getCurrentWindow();
    let gone = false;
    let stop: (() => void) | undefined;
    // Silent: with no answer the room stays, which hides nothing.
    const read = () => { own.isFullscreen().then((full) => { if (!gone) setThere(!full); }).catch(() => {}); };
    read();
    own.onResized(read).then((unlisten) => { if (gone) unlisten(); else stop = unlisten; }).catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);
  return there;
}
