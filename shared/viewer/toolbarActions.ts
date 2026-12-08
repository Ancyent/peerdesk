// The session actions both viewer toolbars offer, in the order both show them.
//
// The web's floating overlay and the desktop's docked strip lay their buttons
// out differently, but they render this list, so the shared actions appear in
// the same order and behind the same capability gates on both. Labels stay
// with each toolbar: the web's overlay and the desktop's strip name their
// buttons from their own `viewer:controls.*` and `viewer:toolbar.*` keys.
// Actions that exist on one side only (fullscreen and disconnect, placed by
// each layout; view-only, screenshot and Ctrl+Alt+Del on the web) are not in
// this list.

export type ViewerActionId = 'stats' | 'cursor' | 'quality' | 'files' | 'clipboard' | 'audio';

/** What the host announced. `undefined` means it never said: an agent older
 *  than the capabilities message. */
export interface ViewerActionCaps {
  canFileTransfer?: boolean;
  canClipboard?: boolean;
  canAudio?: boolean;
}

export interface ViewerAction {
  id: ViewerActionId;
  icon: string;
  /** Whether the host's announced capabilities allow the action. */
  allowed: (caps: ViewerActionCaps) => boolean;
}

export const VIEWER_ACTIONS: readonly ViewerAction[] = [
  { id: 'stats', icon: '📊', allowed: () => true },
  { id: 'cursor', icon: '🖱', allowed: () => true },
  { id: 'quality', icon: '⚙', allowed: () => true },
  // An older agent that never said still accepts files: silence is not denial.
  { id: 'files', icon: '📁', allowed: (c) => c.canFileTransfer !== false },
  // Only an explicit `true`: older agents never synced the clipboard.
  { id: 'clipboard', icon: '📋', allowed: (c) => c.canClipboard === true },
  // Only an explicit `true`: older agents send no sound. The toolbars swap
  // this icon for a muted one while the sound is off.
  { id: 'audio', icon: '🔊', allowed: (c) => c.canAudio === true },
];

/** The shared actions this host allows, in toolbar order. */
export function viewerActions(caps: ViewerActionCaps): ViewerAction[] {
  return VIEWER_ACTIONS.filter((a) => a.allowed(caps));
}
