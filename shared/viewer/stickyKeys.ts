/** Keys a phone's keyboard does not have, and modifiers that count for the next
 *  key only: there is nothing to hold down while typing with the same thumb.
 *
 *  A key goes out together with its modifiers, pressed and let go in one run,
 *  so nothing can stay held on the other machine. */
import type { KeyPress } from './softKeyboard';

export const MODIFIERS = { Control: 'ControlLeft', Alt: 'AltLeft', Shift: 'ShiftLeft', Meta: 'MetaLeft' } as const;
export type Modifier = keyof typeof MODIFIERS;
export interface KeyEventOut { type: 'key_down' | 'key_up'; key: string; code: string }

/** A shortcut is about the key and not the letter: the machine needs to be told
 *  which key that is on a keyboard. */
function asKey({ key, code }: KeyPress): KeyPress {
  if (code) return { key, code };
  if (/^[a-z]$/i.test(key)) return { key: key.toLowerCase(), code: `Key${key.toUpperCase()}` };
  if (/^\d$/.test(key)) return { key, code: `Digit${key}` };
  return { key, code: key === ' ' ? 'Space' : '' };
}

export function pressWith(held: Iterable<Modifier>, pressed: KeyPress): KeyEventOut[] {
  const mods = [...held].map(m => ({ key: m as string, code: MODIFIERS[m] as string }));
  const keys = [...mods, mods.length ? asKey(pressed) : pressed];
  return [
    ...keys.map(k => ({ type: 'key_down' as const, ...k })),
    ...keys.reverse().map(k => ({ type: 'key_up' as const, ...k })),
  ];
}
