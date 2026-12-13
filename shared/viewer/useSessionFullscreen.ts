import { useCallback, useEffect, useState } from 'react';

/** Full screen for one session: its whole area, and whether its bar, put away
 *  there, was called back. */
export function useSessionFullscreen(target: { current: HTMLElement | null }) {
  const [on, setOn] = useState(false);
  const [barOpen, setBarOpen] = useState(false);

  useEffect(() => {
    const changed = () => {
      setOn(document.fullscreenElement !== null && document.fullscreenElement === target.current);
      setBarOpen(false);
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
