import { useCallback, useEffect, useRef, useState } from 'react';

/** Full screen for one session: its whole area, and whether its bar, put away
 *  there, was called back. */
export function useSessionFullscreen(
  target: { current: HTMLElement | null },
  /** Puts the keyboard back on the remote screen: the button that had it may
   *  have gone with the bar. */
  focusScreen: () => void,
  /** Makes the session's own window cover the screen, where it has one. The
   *  page may only do it right after a click; a window always can. */
  coverWithWindow?: (on: boolean) => Promise<void>,
  /** The page itself has no full screen to give, as in an Android web view. */
  onlyWindow = false,
) {
  const [on, setOn] = useState(false);
  const was = useRef(false);
  const byWindow = useRef(false);
  const latest = useRef({ focusScreen, coverWithWindow });
  latest.current = { focusScreen, coverWithWindow };
  const [barOpen, setBarOpen] = useState(false);

  const changed = useCallback(() => {
    const now = byWindow.current || (document.fullscreenElement !== null && document.fullscreenElement === target.current);
    if (now === was.current) return;
    was.current = now;
    setOn(now);
    setBarOpen(false);
    // Not from a dialog that is open elsewhere on the page.
    const active = document.activeElement;
    if (!active || active === document.body || target.current?.contains(active)) latest.current.focusScreen();
  }, [target]);

  useEffect(() => {
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, [changed]);

  // Silent both ways: a refusal is normal (a permission policy, already in the
  // requested state) and the button shows the real state either way. Phones
  // without full screen for anything but video have no method at all.
  const cover = useCallback(async (full: boolean) => {
    try {
      await latest.current.coverWithWindow?.(full);
      byWindow.current = full && latest.current.coverWithWindow !== undefined;
    } catch { /* the window stays as it is */ }
    changed();
  }, [changed]);

  const leave = useCallback(() => {
    if (byWindow.current) void cover(false);
    else if (document.fullscreenElement) document.exitFullscreen?.()?.catch(() => {});
  }, [cover]);

  /** Without anybody having clicked. */
  const enter = useCallback(() => {
    if (was.current) return;
    const asked = onlyWindow ? undefined : target.current?.requestFullscreen?.();
    if (asked) asked.catch(() => cover(true));
    else void cover(true);
  }, [target, cover, onlyWindow]);

  const toggle = useCallback(() => {
    if (byWindow.current || document.fullscreenElement) leave();
    else if (onlyWindow) enter();
    else target.current?.requestFullscreen?.()?.catch(() => {});
  }, [target, leave, enter, onlyWindow]);

  return { on, toggle, enter, leave, barOpen, toggleBar: useCallback(() => setBarOpen(v => !v), []) };
}
