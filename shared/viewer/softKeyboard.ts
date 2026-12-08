/** Typing on a phone's on-screen keyboard, sent to the host as key events.
 *
 *  Android keyboards do not send usable keydown events: most keys arrive as
 *  "Unidentified" (keyCode 229), and word suggestions rewrite text in place.
 *  So the viewer types into a hidden text field and sends the difference
 *  between what the field held before and after each change: so many
 *  Backspaces, then the new characters. A suggestion that replaces a word
 *  comes out as Backspaces and the replacement, which is what the host should
 *  see anyway.
 *
 *  The field starts with SENTINEL so a Backspace on an "empty" field still
 *  changes its value and is noticed. */

export const SENTINEL = '​​​​';

export interface KeyPress { key: string; code: string; }

/** Key presses that turn `prev` into `next`. */
export function typedKeys(prev: string, next: string): KeyPress[] {
  let common = 0;
  const max = Math.min(prev.length, next.length);
  while (common < max && prev[common] === next[common]) common++;
  const out: KeyPress[] = [];
  for (let i = common; i < prev.length; i++) {
    // Eating into the sentinel is still one Backspace on the host per
    // character the user deleted.
    out.push({ key: 'Backspace', code: 'Backspace' });
  }
  for (const ch of next.slice(common)) {
    if (ch === '​') continue;
    if (ch === '\n') out.push({ key: 'Enter', code: 'Enter' });
    // An empty code makes the agent type the character itself, which keeps
    // the host's keyboard layout out of the way.
    else out.push({ key: ch, code: '' });
  }
  return out;
}

/** The value to reset the field to after a change. Keeps the field short so
 *  the diff stays cheap, and re-arms the sentinel once Backspaces ate into it. */
export function rearm(value: string): string {
  if (!value.startsWith(SENTINEL) || value.length > 64) return SENTINEL;
  return value;
}
