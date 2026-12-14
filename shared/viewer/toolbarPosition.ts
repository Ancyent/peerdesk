// Which edge of the session the bar docks to. The web keeps it per user on the
// server, the desktop in its settings file; both read it through here.

export type ToolbarPosition = 'top' | 'left' | 'bottom' | 'right';

export const TOOLBAR_POSITIONS: readonly ToolbarPosition[] = ['top', 'left', 'bottom', 'right'];

export const DEFAULT_TOOLBAR_POSITION: ToolbarPosition = 'top';

/** Anything the server or the settings file might hold, as a position. */
export function toToolbarPosition(value: unknown): ToolbarPosition {
  return typeof value === 'string' && (TOOLBAR_POSITIONS as readonly string[]).includes(value)
    ? (value as ToolbarPosition)
    : DEFAULT_TOOLBAR_POSITION;
}

export function isVerticalToolbar(p: ToolbarPosition): boolean {
  return p === 'left' || p === 'right';
}

/** Flex direction of the session container that puts the bar on the chosen
 *  edge. The bar always comes first in the DOM, so the keyboard order stays the
 *  same; the `-reverse` directions move it to the far edge. */
export function sessionFlexDirection(p: ToolbarPosition): 'column' | 'column-reverse' | 'row' | 'row-reverse' {
  switch (p) {
    case 'top': return 'column';
    case 'bottom': return 'column-reverse';
    case 'left': return 'row';
    case 'right': return 'row-reverse';
  }
}
