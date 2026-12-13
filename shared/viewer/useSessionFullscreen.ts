import { useCallback, useEffect, useRef, useState } from 'react';

/** Full screen for one session: its whole area, and whether its bar, put away
 *  there, was called back. */
export function useSessionFullscreen(
  target: { current: HTMLElement | null },
  /** Puts the keyboard back on the remote screen: the button that had it may
   *  have gone with the bar. */
  focusScreen: () => void,
) {
  const [on, setOn] = useState(false);
  const was = useRef(false);
  const focus = useRef(focusScreen);
  focus.current = focusScreen;
  const [barOpen, setBarOpen] = useState(false);

  useEffect(() => {
    const changed = () => {
      const now = document.fullscreenElement !== null && document.fullscreenElement === target.current;
      if (now === was.current) return;
      was.current = now;
      setOn(now);
      setBarOpen(false);
      // Not from a dialog that is open elsewhere on the page.
      const active = document.activeElement;
      if (!active || active === document.body || target.current?.contains(active)) focus.current();
    };
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, [target]);

  // Silent both ways: a refusal is normal (a permission policy, already in the
  // requested state) and the button shows the real state either way. Phones
  // without full screen for anything but video have no method at all.
  const toggle = useCallback(() => {
    const done = document.fullscreenElement ? document.exitFullscreen?.() : target.current?.requestFullscreen?.();
    done?.catch(() => {});
  }, [target]);

  return { on, toggle, barOpen, toggleBar: useCallback(() => setBarOpen(v => !v), []) };
}
