// The browser's Clipboard API as a LocalClipboard.
//
// Reading needs a secure context and either the `clipboard-read` permission
// (Chromium: asked once, then remembered) or a user gesture with a browser
// confirmation (Firefox, Safari: a "Paste" popup every time). Only the first
// is usable for automatic sync; the second is left to explicit buttons.
// Writing works while the page has focus in Chromium, and may need a user
// gesture elsewhere -- the sync hook keeps the text pending until one comes.
import type { LocalClipboard, ReadAccess } from './useClipboardSync';

const unsupported = () => Promise.reject(new Error('clipboard unavailable'));

export const browserClipboard: LocalClipboard = {
  readText: () => (navigator.clipboard?.readText ? navigator.clipboard.readText() : unsupported()),
  writeText: (text: string) =>
    navigator.clipboard?.writeText ? navigator.clipboard.writeText(text) : unsupported(),
  readAccess: async (): Promise<ReadAccess> => {
    if (typeof window === 'undefined' || !window.isSecureContext || !navigator.clipboard?.readText) {
      return 'unsupported';
    }
    try {
      // Not in TypeScript's PermissionName union, and Firefox/Safari throw on
      // it -- which is the right answer: they cannot read without a popup.
      const status = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
      return status.state;
    } catch {
      return 'unsupported';
    }
  },
};
