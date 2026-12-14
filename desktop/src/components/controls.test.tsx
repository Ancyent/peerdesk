// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';
import { CopyButton } from './CopyButton';
import { UpdateBadge } from './UpdateBadge';
import { UpdateDialog } from './UpdateDialog';
import { FileTransferModal } from './FileTransferModal';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const update = vi.hoisted(() => ({
  current: {} as Record<string, unknown>,
}));
vi.mock('../update/UpdateManager', () => ({ useUpdate: () => update.current }));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(ui: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider>{ui}</NotifyProvider>); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

const text = () => document.body.textContent ?? '';
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

describe('UpdateBadge', () => {
  it('shows only when there is an update, and opens the dialog', () => {
    const check = vi.fn();
    update.current = { available: false, latest: '0.6.20', check };
    render(<UpdateBadge />);
    expect(document.querySelector('button')).toBeNull();
    act(() => { root!.unmount(); });
    update.current = { available: true, latest: '0.6.20', check };
    render(<UpdateBadge />);
    expect(text()).toContain('Update available · v0.6.20');
    act(() => { document.querySelector('button')!.click(); });
    expect(check).toHaveBeenCalledWith(true);
  });
});

describe('CopyButton', () => {
  const writeText = vi.fn();
  beforeEach(() => {
    writeText.mockReset();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  it('shows a tick and announces "Copied"', async () => {
    writeText.mockResolvedValue(undefined);
    render(<CopyButton text="secret" label="Copy" />);
    await act(async () => { document.querySelector('button')!.click(); });
    await flush();
    expect(writeText).toHaveBeenCalledWith('secret');
    expect(document.querySelector('[role="status"]')!.textContent).toBe('Copied');
  });

  it('says "Copied" in a toast in toast mode, then runs onCopied', async () => {
    writeText.mockResolvedValue(undefined);
    const onCopied = vi.fn();
    render(<CopyButton text="secret" label="Copy & Close" feedback="toast" onCopied={onCopied} />);
    await act(async () => { document.querySelector('button')!.click(); });
    await flush();
    expect(onCopied).toHaveBeenCalled();
    expect(text()).toContain('Copied');
  });

  it('reports a clipboard failure and does not run onCopied', async () => {
    writeText.mockRejectedValue(new Error('no'));
    const onCopied = vi.fn();
    render(<CopyButton text="secret" label="Copy" onCopied={onCopied} />);
    await act(async () => { document.querySelector('button')!.click(); });
    await flush();
    expect(onCopied).not.toHaveBeenCalled();
    expect(text()).toContain('Could not copy to the clipboard');
  });
});

describe('UpdateDialog', () => {
  const actions = () => ({
    install: vi.fn(), dismiss: vi.fn(), snooze: vi.fn(), skip: vi.fn(),
  });
  const base = (a: ReturnType<typeof actions>, over: Record<string, unknown> = {}) => ({
    promptOpen: true, current: '0.6.15', latest: '0.6.16', notes: 'Fixes', status: 'idle', progress: 0,
    ...a, ...over,
  });
  const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement | null;
  const button = (name: string) =>
    Array.from(document.querySelectorAll('button')).find((b) => b.textContent === name) as HTMLButtonElement;

  it('renders nothing when no prompt is due', () => {
    update.current = base(actions(), { promptOpen: false });
    render(<UpdateDialog />);
    expect(dialog()).toBeNull();
  });

  it('is a labelled dialog, and no button waits for the Enter of someone typing', () => {
    update.current = base(actions());
    render(<UpdateDialog />);
    const d = dialog()!;
    expect(document.getElementById(d.getAttribute('aria-labelledby')!)!.textContent).toBe('A new version is ready');
    expect(document.activeElement).toBe(d);
  });

  it('keeps its choices', () => {
    const a = actions();
    update.current = base(a);
    render(<UpdateDialog />);
    act(() => { button('Update now').click(); });
    act(() => { button('Later').click(); });
    act(() => { button('Skip this version').click(); });
    expect(a.install).toHaveBeenCalledTimes(1);
    expect(a.snooze).toHaveBeenCalledTimes(1);
    expect(a.skip).toHaveBeenCalledTimes(1);
  });

  it('says when installing did not work, and offers to try again', () => {
    const a = actions();
    update.current = base(a, { installFailed: true });
    render(<UpdateDialog />);
    expect(text()).toContain('The update could not be installed. Nothing changed.');
    act(() => { button('Try again').click(); });
    expect(a.install).toHaveBeenCalledTimes(1);
  });

  it('Esc means "Not now"', () => {
    const a = actions();
    update.current = base(a);
    render(<UpdateDialog />);
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(a.dismiss).toHaveBeenCalledTimes(1);
  });

  it('cannot be closed while the update downloads', () => {
    const a = actions();
    update.current = base(a, { status: 'downloading', progress: 0.42 });
    render(<UpdateDialog />);
    expect(text()).toContain('42%');
    expect(button('Later')).toBeUndefined();
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(a.dismiss).not.toHaveBeenCalled();
  });
});

describe('FileTransferModal', () => {
  const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement;

  it('is a labelled dialog that closes on Esc and from its close button', () => {
    const onClose = vi.fn();
    render(<FileTransferModal ftChannel={null} onClose={onClose} />);
    expect(document.getElementById(dialog().getAttribute('aria-labelledby')!)!.textContent).toBe('File transfer');
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(onClose).toHaveBeenCalledTimes(1);
    act(() => { (dialog().querySelector('button[aria-label="Close"]') as HTMLButtonElement).click(); });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps the file picker reachable from the keyboard', () => {
    render(<FileTransferModal ftChannel={null} onClose={() => {}} />);
    const input = dialog().querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.style.display).not.toBe('none');
  });

  it('switches between the send and receive tabs', () => {
    render(<FileTransferModal ftChannel={null} onClose={() => {}} />);
    const tabs = Array.from(dialog().querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    act(() => { tabs[1].click(); });
    expect(text()).toContain('No incoming files yet');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
  });

  it('offers a file to the agent over the channel', () => {
    const send = vi.fn();
    const channel = { readyState: 'open', send, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as RTCDataChannel;
    render(<FileTransferModal ftChannel={channel} onClose={() => {}} />);
    const input = dialog().querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['hello'], 'a.txt');
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(JSON.parse(send.mock.calls[0][0])).toMatchObject({ type: 'ft_offer', name: 'a.txt', size: 5 });
    expect(text()).toContain('a.txt');
  });

  it('does not offer an empty file, and says why', () => {
    const send = vi.fn();
    const channel = { readyState: 'open', send, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as RTCDataChannel;
    render(<FileTransferModal ftChannel={channel} onClose={() => {}} />);
    const input = dialog().querySelector('input[type="file"]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File([], 'empty.txt')], configurable: true });
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(send).not.toHaveBeenCalled();
    expect(text()).toContain('The file is empty');
  });
});
