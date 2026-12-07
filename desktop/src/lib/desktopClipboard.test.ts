// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { desktopClipboard, resetDesktopClipboardProbe } from './desktopClipboard';

beforeEach(() => {
  invoke.mockReset();
  resetDesktopClipboardProbe();
});

describe('desktopClipboard', () => {
  it('uses the system clipboard through the backend, with no prompt', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'clipboard_native') return true;
      if (cmd === 'clipboard_read_text') return 'from the system';
      return undefined;
    });
    expect(await desktopClipboard.readAccess()).toBe('granted');
    expect(await desktopClipboard.readText()).toBe('from the system');
    await desktopClipboard.writeText('to the system');
    expect(invoke).toHaveBeenCalledWith('clipboard_write_text', { text: 'to the system' });
  });

  it('surfaces a backend failure instead of falling back', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'clipboard_native') return true;
      throw new Error('X11 unavailable');
    });
    await expect(desktopClipboard.readText()).rejects.toThrow();
  });

  it('falls back to the webview clipboard where the backend has none (Android)', async () => {
    invoke.mockImplementation(async (cmd: string) => (cmd === 'clipboard_native' ? false : undefined));
    const writeText = vi.fn(async () => {});
    const readText = vi.fn(async () => 'from the webview');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, readText }, configurable: true });
    expect(await desktopClipboard.readText()).toBe('from the webview');
    await desktopClipboard.writeText('x');
    expect(writeText).toHaveBeenCalledWith('x');
    expect(invoke).not.toHaveBeenCalledWith('clipboard_read_text');
    // No silent automatic reads there: whatever the webview reports, never a
    // blanket 'granted'.
    expect(await desktopClipboard.readAccess()).not.toBe('granted');
  });

  it('treats a backend that cannot even answer the probe as absent', async () => {
    invoke.mockRejectedValue(new Error('command not found'));
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    expect(await desktopClipboard.readAccess()).toBe('unsupported');
  });
});
