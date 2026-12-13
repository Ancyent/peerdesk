import { useEffect, useRef } from 'react';
import { WheelSteps } from './wheelSteps';

/** Sends the wheel over `element` as scroll steps.
 *
 *  React's own wheel listeners cannot stop the browser from acting too, and
 *  Ctrl with the wheel would then zoom this app along with the remote one. */
export function useWheel(element: () => HTMLElement | null, active: boolean, onScroll: (dx: number, dy: number) => void): void {
  const steps = useRef(new WheelSteps()).current;
  const latest = useRef(onScroll);
  latest.current = onScroll;
  const find = useRef(element);
  find.current = element;
  useEffect(() => {
    const el = active ? find.current() : null;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = steps.push(e.deltaX, e.deltaY, e.deltaMode);
      if (s) latest.current(s.dx, s.dy);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [active, steps]);
}
