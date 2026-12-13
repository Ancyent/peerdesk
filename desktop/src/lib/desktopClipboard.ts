// The local clipboard for the desktop viewer's clipboard sync: the system
// clipboard through the Tauri backend (src-tauri/src/clipboard.rs), which
// needs no focus, gesture or prompt, so sync runs both ways on its own.
// On a phone the app around the page has it (src/phone/shell.ts). Without either
// it falls back to the webview's Clipboard API, i.e. the same manual flow as a
// browser without permission.
import { invoke } from '@tauri-apps/api/core';
import { browserClipboard, type LocalClipboard, type ReadAccess } from '@pd/clipboard';
import { phoneShell } from '../phone/shell';

let nativeProbe: Promise<boolean> | null = null;

/** Whether the backend serves the clipboard; asked once per app run. */
function native(): Promise<boolean> {
  if (!nativeProbe) {
    nativeProbe = invoke<boolean>('clipboard_native').then(v => v === true, () => false);
  }
  return nativeProbe;
}

/** Test seam: forget the probe result. */
export function resetDesktopClipboardProbe() {
  nativeProbe = null;
}

export const desktopClipboard: LocalClipboard = {
  async readText() {
    const phone = phoneShell();
    if (phone) return phone.paste();
    if (await native()) return invoke<string>('clipboard_read_text');
    return browserClipboard.readText();
  },
  async writeText(text: string) {
    const phone = phoneShell();
    if (phone) { phone.copy(text); return; }
    if (await native()) {
      await invoke('clipboard_write_text', { text });
      return;
    }
    return browserClipboard.writeText(text);
  },
  async readAccess(): Promise<ReadAccess> {
    if (phoneShell() || await native()) return 'granted';
    return browserClipboard.readAccess();
  },
};
