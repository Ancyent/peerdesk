/** The control that had the focus is gone, and nothing took it over. */
export function focusIsLost(): boolean {
  const at = document.activeElement;
  return !at || at === document.body || !at.isConnected;
}
