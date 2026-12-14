export interface DisplayInfo {
  index: number;
  width: number;
  height: number;
  is_primary: boolean;
}

/** The main screen first, so it is number 1; the others in the host's order.
 *  Only the number shown is friendly: switching uses the real `index`. */
export function orderedDisplays(displays: DisplayInfo[]): DisplayInfo[] {
  return [...displays].sort(
    (a, b) => Number(b.is_primary) - Number(a.is_primary) || a.index - b.index,
  );
}
