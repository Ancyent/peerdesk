// Where the in-session viewer toolbar docks. Stored locally in AppSettings
// (`toolbar_position`, persisted by the agent's settings file), like the
// desktop's language: this client has no per-user server settings.

export type ToolbarPosition = 'top' | 'left' | 'bottom' | 'right';

export const TOOLBAR_POSITIONS: readonly ToolbarPosition[] = ['top', 'left', 'bottom', 'right'];

/** The desktop toolbar has always been a strip across the top. */
export const DEFAULT_TOOLBAR_POSITION: ToolbarPosition = 'top';

/** Anything read from the settings file, as a position. */
export function toToolbarPosition(value: unknown): ToolbarPosition {
  return typeof value === 'string' && (TOOLBAR_POSITIONS as readonly string[]).includes(value)
    ? (value as ToolbarPosition)
    : DEFAULT_TOOLBAR_POSITION;
}

export function isVerticalToolbar(p: ToolbarPosition): boolean {
  return p === 'left' || p === 'right';
}

/** Flex direction of the session container that puts the toolbar on the
 *  chosen edge. The toolbar always comes first in the DOM (so keyboard focus
 *  order stays the same); the `-reverse` directions move it to the far edge. */
export function sessionFlexDirection(p: ToolbarPosition): 'column' | 'column-reverse' | 'row' | 'row-reverse' {
  switch (p) {
    case 'top': return 'column';
    case 'bottom': return 'column-reverse';
    case 'left': return 'row';
    case 'right': return 'row-reverse';
  }
}
