/** A nine-digit peer ID grouped for reading, as `123·456·789`. Anything that
 *  is not exactly nine digits comes back unchanged. Both viewer toolbars show
 *  the ID through this, so they read the same. */
export function formatPeerId(id: string): string {
  return /^\d{9}$/.test(id) ? `${id.slice(0, 3)}·${id.slice(3, 6)}·${id.slice(6)}` : id;
}
