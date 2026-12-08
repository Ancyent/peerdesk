/** A corner of the remote-screen stage, for overlays that sit inset in it. */
export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Inline placement for an 8px-inset overlay in the given corner. */
export function cornerStyle(c: Corner): { top?: number; bottom?: number; left?: number; right?: number } {
  const [v, h] = c.split('-') as ['top' | 'bottom', 'left' | 'right'];
  return { [v]: 8, [h]: 8 };
}
