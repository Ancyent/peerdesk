/** A nine-digit ID grouped for reading, as `123 456 789`. Anything that is not
 *  exactly nine digits comes back unchanged, so a field that shows this does
 *  not move the caret while someone is still typing. */
export function formatPeerId(id: string): string {
  return /^\d{9}$/.test(id) ? `${id.slice(0, 3)} ${id.slice(3, 6)} ${id.slice(6)}` : id;
}
