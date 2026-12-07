// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ClipboardPanel } from './ClipboardPanel';
import type { ClipboardSync } from './useClipboardSync';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = (k: string, vars?: Record<string, unknown>) => (vars ? `${k} ${JSON.stringify(vars)}` : k);

function fakeSync(over: Partial<ClipboardSync> = {}): ClipboardSync {
  return {
    receive: vi.fn(),
    remoteText: null,
    pendingWrite: false,
    access: 'granted',
    notice: null,
    syncLocal: vi.fn(async () => false),
    beforePaste: vi.fn(async () => {}),
    flushPending: vi.fn(),
    requestAccess: vi.fn(async () => {}),
    copyRemote: vi.fn(async () => true),
    sendText: vi.fn(() => 'sent' as const),
    sendLocalClipboard: vi.fn(async () => 'sent' as const),
    ...over,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(sync: ClipboardSync, canReadOnRequest = true, onClose = () => {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<ClipboardPanel sync={sync} t={t} onClose={onClose} canReadOnRequest={canReadOnRequest} />); });
}

const q = (sel: string) => document.querySelector(sel);
const button = (key: string) =>
  Array.from(document.querySelectorAll('button')).find(b => b.textContent === key) ?? null;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

describe('ClipboardPanel', () => {
  it('says automatic sync is on when the clipboard can be read', () => {
    render(fakeSync({ access: 'granted' }));
    expect(q('[data-role="clipboard-status"]')?.getAttribute('data-access')).toBe('granted');
    expect(button('viewer:clipboard.allow')).toBeNull();
  });

  it('offers to allow access when the browser would ask, and asks only on click', () => {
    const sync = fakeSync({ access: 'prompt' });
    render(sync);
    expect(sync.requestAccess).not.toHaveBeenCalled();
    act(() => { button('viewer:clipboard.allow')!.click(); });
    expect(sync.requestAccess).toHaveBeenCalledTimes(1);
  });

  it('explains when automatic sync is impossible or blocked', () => {
    render(fakeSync({ access: 'unsupported' }));
    expect(q('[data-role="clipboard-status"]')?.textContent).toBe('viewer:clipboard.autoUnsupported');
    act(() => { root?.unmount(); });
    render(fakeSync({ access: 'denied' }));
    expect(q('[data-role="clipboard-status"]')?.textContent).toBe('viewer:clipboard.autoDenied');
  });

  it('shows that nothing was copied on the host yet', () => {
    render(fakeSync());
    expect(q('[data-role="clipboard-remote-empty"]')).not.toBeNull();
    expect(button('viewer:clipboard.copy')).toBeNull();
  });

  it('shows the host text, flags it pending, and copies it on click', async () => {
    const sync = fakeSync({ remoteText: 'from the host', pendingWrite: true });
    render(sync);
    expect(q('[data-role="clipboard-remote"]')?.textContent).toBe('from the host');
    expect(q('[data-role="clipboard-pending"]')).not.toBeNull();
    act(() => { button('viewer:clipboard.copy')!.click(); });
    await flush();
    expect(sync.copyRemote).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain('viewer:clipboard.copied');
  });

  it('truncates a long host text in the preview', () => {
    render(fakeSync({ remoteText: 'x'.repeat(5000) }));
    expect(q('[data-role="clipboard-remote"]')!.textContent!.length).toBe(2001);
  });

  it('sends typed text and clears the box', () => {
    const sync = fakeSync({ access: 'unsupported' });
    render(sync);
    const ta = q('textarea') as HTMLTextAreaElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(ta, 'typed here');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { button('viewer:clipboard.send')!.click(); });
    expect(sync.sendText).toHaveBeenCalledWith('typed here');
    expect((q('textarea') as HTMLTextAreaElement).value).toBe('');
    expect(document.body.textContent).toContain('viewer:clipboard.sent');
  });

  it('hides "send my clipboard" where the clipboard cannot be read at all', () => {
    render(fakeSync({ access: 'unsupported' }), false);
    expect(button('viewer:clipboard.sendClipboard')).toBeNull();
  });

  it('sends the local clipboard on request', async () => {
    const sync = fakeSync();
    render(sync, true);
    act(() => { button('viewer:clipboard.sendClipboard')!.click(); });
    await flush();
    expect(sync.sendLocalClipboard).toHaveBeenCalledTimes(1);
  });

  it('says when a clipboard is over the size limit', () => {
    render(fakeSync({ notice: { kind: 'remote_too_large', size: 3 * 1024 * 1024 } }));
    const n = q('[data-role="clipboard-notice"]')!.textContent!;
    expect(n).toContain('viewer:clipboard.remoteTooLarge');
    expect(n).toContain('3.0 MB');
    expect(n).toContain('1.0 MB');
  });

  it('closes', () => {
    const onClose = vi.fn();
    render(fakeSync(), true, onClose);
    act(() => { (q('button[aria-label="viewer:clipboard.close"]') as HTMLButtonElement).click(); });
    expect(onClose).toHaveBeenCalled();
  });
});
