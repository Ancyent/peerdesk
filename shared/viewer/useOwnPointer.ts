import { useEffect, useMemo, useState } from 'react';

/** The machines it was turned off for; it is on for every other one. */
const KEY = 'pd-own-pointer-off';

const kept = (): string[] => {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

/** Whether this viewer points with a pointer of its own and leaves the one at
 *  that machine alone, except to click, drag, scroll or look. On unless turned
 *  off for that machine, which is kept on this device. */
export function useOwnPointer({ peerId, offered, connected, watching, tell }: {
  peerId: string;
  /** The host knows how, and lets this viewer use its mouse. */
  offered: boolean;
  connected: boolean;
  /** This viewer only looks on: it points at nothing. */
  watching: boolean;
  tell: (on: boolean) => void;
}) {
  const before = useMemo(() => !kept().includes(peerId), [peerId]);
  const [chosen, setChosen] = useState<{ peerId: string; on: boolean } | null>(null);
  const on = chosen?.peerId === peerId ? chosen.on : before;
  // Every connection starts without one.
  useEffect(() => { if (connected && offered) tell(on && !watching); }, [connected, offered, on, watching, tell]);

  const set = (next: boolean) => {
    setChosen({ peerId, on: next });
    try {
      const others = kept().filter(id => id !== peerId);
      localStorage.setItem(KEY, JSON.stringify(next ? others : [...others, peerId]));
    } catch { /* storage is off: for this session only */ }
  };
  return { on: on && offered, set };
}
