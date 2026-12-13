import type { DisplayInfo } from './displays';

/** The screen to ask for when the host lists its screens. A new session starts
 *  on the main one, not wherever an earlier session was left; a session that
 *  came back stays on the screen it was showing, while that still exists. */
export function displayToShow(displays: DisplayInfo[], showing: number | null): number | null {
  if (showing !== null && displays.some(d => d.index === showing)) return showing;
  return (displays.find(d => d.is_primary) ?? displays[0])?.index ?? null;
}
