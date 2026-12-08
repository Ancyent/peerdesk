// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';
import { ModeDropdown } from './ModeDropdown';
import { RecentItem } from './RecentItem';
import { CopyButton } from './CopyButton';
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
const key = (el: Element, k: string) =>
  act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

describe('ModeDropdown', () => {
  const trigger = () => document.querySelector('[aria-haspopup="listbox"]') as HTMLButtonElement;
  const options = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'));

  it('is a button that reports whether it is open', () => {
    render(<><span id="lbl">Access mode</span><ModeDropdown labelledBy="lbl" value="view_only" onChange={() => {}} /></>);
    expect(trigger().tagName).toBe('BUTTON');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(trigger().getAttribute('aria-labelledby')).toMatch(/^lbl /);
    act(() => { trigger().click(); });
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(options()).toHaveLength(3);
    // Focus lands on the selected option.
    expect(document.activeElement).toBe(options()[1]);
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
  });

  it('closes on Esc and gives focus back to the button', () => {
    render(<ModeDropdown value="full" onChange={() => {}} />);
    act(() => { trigger().click(); });
    key(options()[0], 'Escape');
    expect(options()).toHaveLength(0);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger());
  });

  it('opens with ArrowDown, moves with the arrows and picks with a click', () => {
    const onChange = vi.fn();
    render(<ModeDropdown value="full" onChange={onChange} />);
    key(trigger(), 'ArrowDown');
    expect(options()).toHaveLength(3);
    key(options()[0], 'ArrowDown');
    expect(document.activeElement).toBe(options()[1]);
    key(options()[1], 'ArrowDown');
    key(options()[2], 'ArrowDown');
    expect(document.activeElement).toBe(options()[0]);
    key(options()[0], 'End');
    expect(document.activeElement).toBe(options()[2]);
    act(() => { options()[2].click(); });
    expect(onChange).toHaveBeenCalledWith('no_incoming');
    expect(options()).toHaveLength(0);
  });
});

describe('RecentItem', () => {
  it('is a labelled button that connects', () => {
    const onConnect = vi.fn();
    render(<RecentItem peerId="123456789" onConnect={onConnect} />);
    const btn = document.querySelector('button')!;
    expect(btn.getAttribute('aria-label')).toBe('Connect to 123 456 789');
    act(() => { btn.click(); });
    expect(onConnect).toHaveBeenCalledWith('123456789');
  });

  it('has no imperative hover handlers left', () => {
    render(<RecentItem peerId="123456789" onConnect={() => {}} />);
    const btn = document.querySelector('button')!;
    const before = btn.style.background;
    act(() => { btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    expect(btn.style.background).toBe(before);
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

  it('is a labelled dialog with a labelled close button', () => {
    update.current = base(actions());
    render(<UpdateDialog />);
    const d = dialog()!;
    expect(document.getElementById(d.getAttribute('aria-labelledby')!)!.textContent).toBe('Update available');
    expect(d.querySelector('button[aria-label="Close"]')).not.toBeNull();
    expect(d.contains(document.activeElement)).toBe(true);
  });

  it('keeps its four choices', () => {
    const a = actions();
    update.current = base(a);
    render(<UpdateDialog />);
    act(() => { button('Update now').click(); });
    act(() => { button('Not now').click(); });
    act(() => { button('Remind me later').click(); });
    act(() => { button('Skip this version').click(); });
    expect(a.install).toHaveBeenCalledTimes(1);
    expect(a.dismiss).toHaveBeenCalledTimes(1);
    expect(a.snooze).toHaveBeenCalledTimes(1);
    expect(a.skip).toHaveBeenCalledTimes(1);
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
    expect(dialog()!.querySelector('button[aria-label="Close"]')).toBeNull();
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(a.dismiss).not.toHaveBeenCalled();
  });
});

describe('FileTransferModal', () => {
  const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement;

  it('is a labelled dialog that closes on Esc and from its close button', () => {
    const onClose = vi.fn();
    render(<FileTransferModal ftChannel={null} onClose={onClose} />);
    expect(document.getElementById(dialog().getAttribute('aria-labelledby')!)!.textContent).toBe('File Transfer');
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
});
