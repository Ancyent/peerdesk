import type { CSSProperties } from 'react';

// Where the in-session viewer controls sit. Stored per user on the server
// (`users.toolbar_position`, PATCH /users/me) so it follows the user across
// browsers; NULL there means "never chosen".

export type ToolbarPosition = 'top' | 'left' | 'bottom' | 'right';

export const TOOLBAR_POSITIONS: readonly ToolbarPosition[] = ['top', 'left', 'bottom', 'right'];

/** The web viewer's controls have always floated on the left edge. */
export const DEFAULT_TOOLBAR_POSITION: ToolbarPosition = 'left';

/** Anything the server or an older client might hand us, read as a position. */
export function toToolbarPosition(value: unknown): ToolbarPosition {
  return typeof value === 'string' && (TOOLBAR_POSITIONS as readonly string[]).includes(value)
    ? (value as ToolbarPosition)
    : DEFAULT_TOOLBAR_POSITION;
}

export function isVerticalToolbar(p: ToolbarPosition): boolean {
  return p === 'left' || p === 'right';
}

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** A corner of the session the toolbar does not use by default, for the
 *  stats overlay, so the two never stack on top of each other. */
export function statsCornerFor(p: ToolbarPosition): Corner {
  switch (p) {
    case 'left': return 'top-right';
    case 'right': return 'top-left';
    case 'top': return 'bottom-left';
    case 'bottom': return 'top-left';
  }
}

/** Inline placement for an 8px-inset overlay in the given corner. */
export function cornerStyle(c: Corner): { top?: number; bottom?: number; left?: number; right?: number } {
  const [v, h] = c.split('-') as ['top' | 'bottom', 'left' | 'right'];
  return { [v]: 8, [h]: 8 };
}

// Inset from the session's edges, so the controls never sit flush on the
// remote screen's border.
export const TOOLBAR_EDGE = 8;
const EDGE = TOOLBAR_EDGE;

/** Where the controls sit inside the session. `offset` is the user-dragged
 *  position along the free axis (top for a side bar, left for a top/bottom
 *  bar); null means the default for that edge. */
export function shellPlacement(position: ToolbarPosition, offset: number | null): CSSProperties {
  if (isVerticalToolbar(position)) {
    const top = offset ?? EDGE;
    return {
      [position]: EDGE,
      top,
      flexDirection: 'column',
      // Never taller than the session: in a short window the panel scrolls
      // instead of pushing its last buttons off-screen.
      maxHeight: `calc(100% - ${top + EDGE}px)`,
    };
  }
  return {
    [position]: EDGE,
    flexDirection: 'row',
    ...(offset === null
      // Centred on the edge. left+right with auto margins (not left:50% plus a
      // transform) so the bar may use the full width before it wraps.
      ? { left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: 'fit-content', maxWidth: `calc(100% - ${2 * EDGE}px)` }
      : { left: offset, maxWidth: `calc(100% - ${offset + EDGE}px)` }),
  };
}
