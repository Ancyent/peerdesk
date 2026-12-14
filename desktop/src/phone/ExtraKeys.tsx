import { useEffect, useRef, type ReactNode } from 'react';
import type { Modifier, T } from '@pd/viewer';

/** As printed on the keys, the same in every language. */
const MODS: Array<[Modifier, string]> = [['Control', 'Ctrl'], ['Alt', 'Alt'], ['Shift', 'Shift'], ['Meta', 'Win']];
/** A Mac being viewed takes Ctrl as Command and the other way round. */
const MAC_MODS: typeof MODS = [['Control', '⌘'], ['Alt', '⌥'], ['Shift', 'Shift'], ['Meta', 'Ctrl']];
const ARROWS = [['ArrowLeft', '←', 'left'], ['ArrowUp', '↑', 'up'], ['ArrowDown', '↓', 'down'], ['ArrowRight', '→', 'right']] as const;
const REST: Array<[string, string]> = [
  ['Delete', 'Del'], ['Home', 'Home'], ['End', 'End'], ['PageUp', 'PgUp'], ['PageDown', 'PgDn'],
  ...Array.from({ length: 12 }, (_, i): [string, string] => [`F${i + 1}`, `F${i + 1}`]),
];
const HOLD_MS = 400;
const REPEAT_MS = 60;

/** The keys a phone's keyboard lacks, in a row above it. Ctrl, Alt, Shift and
 *  Win stay lit and count for the next key; Win twice is the key by itself. */
export function ExtraKeys({ t, toMac = false, modifiers, onModifier, onKey }: {
  t: T; toMac?: boolean; modifiers: ReadonlySet<Modifier>; onModifier: (m: Modifier) => void; onKey: (key: string) => void;
}) {
  return (
    <div
      data-pd-phone-keys role="group" aria-label={t('viewer:phone.extraKeys')}
      // A button that took the focus would close the keyboard.
      onMouseDown={e => e.preventDefault()}
    >
      <Key name="Escape" onKey={onKey}>Esc</Key>
      <Key name="Tab" onKey={onKey}>Tab</Key>
      {(toMac ? MAC_MODS : MODS).map(([m, label]) => (
        <button key={m} type="button" aria-pressed={modifiers.has(m)} onClick={() => onModifier(m)}>{label}</button>
      ))}
      {ARROWS.map(([name, label, word]) => <Key key={name} name={name} label={t(`viewer:phone.${word}`)} onKey={onKey}>{label}</Key>)}
      {REST.map(([name, label]) => <Key key={name} name={name} onKey={onKey}>{label}</Key>)}
    </div>
  );
}

/** Held down it repeats, like a real one. The first press counts when the finger
 *  lifts: until then it may be a swipe along the row. */
function Key({ name, label, onKey, children }: { name: string; label?: string; onKey: (key: string) => void; children: ReactNode }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const repeated = useRef(false);
  const latest = useRef(onKey);
  latest.current = onKey;
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  const repeat = () => {
    repeated.current = true;
    latest.current(name);
    timer.current = setTimeout(repeat, REPEAT_MS);
  };
  return (
    <button
      type="button" aria-label={label}
      onPointerDown={() => { stop(); repeated.current = false; timer.current = setTimeout(repeat, HOLD_MS); }}
      onPointerUp={stop} onPointerCancel={stop} onPointerLeave={stop}
      onContextMenu={e => e.preventDefault()}
      onClick={() => { if (repeated.current) repeated.current = false; else onKey(name); }}
    >
      {children}
    </button>
  );
}
