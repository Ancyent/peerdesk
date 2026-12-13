/* A web view can reload its page from the keyboard and from its own right-click
 * menu. Here that would drop a live session, or leave the main window without
 * its list of them. */

const isReload = (e: KeyboardEvent) =>
  e.key === 'F5' || ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'r');

const takesText = (t: EventTarget | null) =>
  t instanceof Element && t.closest('input, textarea, [contenteditable="true"]') !== null;

export function guardWindow(on: Window = window): void {
  // Only the browser's own action is stopped: a viewed machine still gets the key.
  on.addEventListener('keydown', (e) => { if (isReload(e)) e.preventDefault(); }, true);
  on.addEventListener('contextmenu', (e) => {
    if (!takesText(e.target) && !on.getSelection()?.toString()) e.preventDefault();
  });
}
