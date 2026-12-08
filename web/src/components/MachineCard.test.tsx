// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import i18n from '../i18n';
import { MachineCard } from './MachineCard';
import { ApiError, type MachineOut } from '../api/client';

const setUpdatePolicy = vi.fn();
let authRole: string | null = 'admin';
vi.mock('../api/client', () => ({
  api: { machines: { setUpdatePolicy: (...a: unknown[]) => setUpdatePolicy(...a) } },
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) { super(message); this.status = status; }
  },
}));
vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ accessToken: 'tok', role: authRole }),
}));

const MACHINE = {
  id: 'm-1',
  peer_id: '933146422',
  name: 'server-prod',
  os: 'linux',
  is_online: true,
  last_seen_at: null,
  created_at: '2026-07-27T10:00:00Z',
  approval_status: 'approved',
  has_saved_password: false,
  auto_update: true,
  update_check_interval: '24h',
  agent_version: '0.6.8',
} as unknown as MachineOut;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(ui: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(ui); });
}

afterEach(() => {
  setUpdatePolicy.mockReset();
  authRole = 'admin';
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

const nameLink = () => document.querySelector<HTMLAnchorElement>('a[href="/viewer/m-1"]');

describe('MachineCard name link', () => {
  it('renders the machine name as an anchor to its session', () => {
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    const link = nameLink();
    expect(link, 'the name must be an anchor so the browser can offer "Open in new window"').not.toBeNull();
    expect(link!.textContent).toBe('server-prod');
  });

  it('connects in-app on a plain left click', () => {
    const onConnect = vi.fn();
    render(<MachineCard machine={MACHINE} onConnect={onConnect} />);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => { nameLink()!.dispatchEvent(ev); });

    expect(onConnect).toHaveBeenCalledWith(MACHINE);
    expect(ev.defaultPrevented).toBe(true);
  });

  it('leaves a ctrl-click to the browser', () => {
    const onConnect = vi.fn();
    render(<MachineCard machine={MACHINE} onConnect={onConnect} />);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    act(() => { nameLink()!.dispatchEvent(ev); });

    expect(onConnect).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it('leaves a meta-click to the browser', () => {
    const onConnect = vi.fn();
    render(<MachineCard machine={MACHINE} onConnect={onConnect} />);

    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, metaKey: true });
    act(() => { nameLink()!.dispatchEvent(ev); });

    expect(onConnect).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(false);
  });

  it('still offers the address for an offline machine but does not connect', () => {
    // The link must exist so the URL is openable; connecting is what is blocked,
    // matching the disabled Connect button.
    const onConnect = vi.fn();
    render(<MachineCard machine={{ ...MACHINE, is_online: false }} onConnect={onConnect} />);

    expect(nameLink()).not.toBeNull();
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    act(() => { nameLink()!.dispatchEvent(ev); });

    expect(onConnect).not.toHaveBeenCalled();
  });
});

const UNITS = 'units: m (minutes), h (hours), d (days), w (weeks); e.g. 30m, 24h, 7d, 2w; default 24h';
const sw = () => document.querySelector<HTMLInputElement>('input[type="checkbox"]');
const intervalInput = () => document.querySelector<HTMLInputElement>('input[type="text"]');
const saveBtn = () => document.querySelector<HTMLButtonElement>('button[aria-label="Save check interval"]');

function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
}

describe('MachineCard uninstalled label', () => {
  it('outside the cleanup tabs it shows the label but no remove button', () => {
    render(<MachineCard machine={{ ...MACHINE, is_online: false, uninstalled_at: new Date().toISOString() }} onConnect={vi.fn()} onDelete={vi.fn()} />);
    expect(document.body.textContent).toContain('Uninstalled ·');
    expect(document.body.textContent).not.toContain('Remove from list');
  });

  it('in a cleanup tab an admin gets the remove button instead of Connect', () => {
    const onDelete = vi.fn();
    render(<MachineCard machine={{ ...MACHINE, is_online: false }} onConnect={vi.fn()} onDelete={onDelete} cleanup="inactive" />);
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.includes('Remove from list'))!;
    act(() => btn.click());
    expect(onDelete).toHaveBeenCalledWith(MACHINE.id);
  });
});

describe('MachineCard delete button', () => {
  it('shows a delete icon, not a "more" ellipsis, and keeps its accessible name', () => {
    const onDelete = vi.fn();
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} onDelete={onDelete} />);
    const btn = document.querySelector<HTMLButtonElement>('button[aria-label="Delete machine"]')!;
    expect(btn).not.toBeNull();
    expect(btn.textContent).not.toContain('···');
    expect(btn.querySelector('svg[aria-hidden]')).not.toBeNull();
    act(() => btn.click());
    expect(onDelete).toHaveBeenCalledWith(MACHINE.id);
  });
});

describe('MachineCard update policy', () => {
  it('shows the agent version', () => {
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    expect(document.body.textContent).toContain('v0.6.8');
  });

  it('shows a dash when the version is unknown', () => {
    render(<MachineCard machine={{ ...MACHINE, agent_version: null } as MachineOut} onConnect={vi.fn()} />);
    expect(document.body.textContent).toContain('—');
  });

  it('hides the controls from a member', () => {
    authRole = 'member';
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    expect(sw()).toBeNull();
    expect(intervalInput()).toBeNull();
  });

  it('admin toggle saves auto_update false', async () => {
    setUpdatePolicy.mockResolvedValue({ ...MACHINE, auto_update: false });
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    expect(sw()!.checked).toBe(true);
    await act(async () => { sw()!.click(); });
    expect(setUpdatePolicy).toHaveBeenCalledWith('tok', 'm-1', { auto_update: false });
  });

  it('shows the units text as helper and rejects 4m without an API call', async () => {
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    expect(document.body.textContent).toContain(UNITS);
    type(intervalInput()!, '4m');
    await act(async () => { saveBtn()!.click(); });
    expect(setUpdatePolicy).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')!.textContent).toContain(UNITS);
  });

  it('saves 7d', async () => {
    setUpdatePolicy.mockResolvedValue({ ...MACHINE, update_check_interval: '7d' });
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    type(intervalInput()!, ' 7D ');
    await act(async () => { saveBtn()!.click(); });
    expect(setUpdatePolicy).toHaveBeenCalledWith('tok', 'm-1', { update_check_interval: '7d' });
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('keeps an unsaved interval when only the toggle is saved', async () => {
    setUpdatePolicy.mockResolvedValue({ ...MACHINE, auto_update: false });
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    type(intervalInput()!, '30m');
    await act(async () => { sw()!.click(); });
    expect(setUpdatePolicy).toHaveBeenCalledWith('tok', 'm-1', { auto_update: false });
    expect(intervalInput()!.value).toBe('30m');
  });

  it('clears the inline error when the interval is edited', async () => {
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    type(intervalInput()!, '4m');
    await act(async () => { saveBtn()!.click(); });
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    type(intervalInput()!, '45m');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows a server rejection of the interval in the UI language, not the server English', async () => {
    setUpdatePolicy.mockRejectedValue(new ApiError(422, 'Value error, bad interval'));
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    type(intervalInput()!, '30m');
    const btn = saveBtn()!; // found by its English label
    await act(async () => { await i18n.changeLanguage('ro'); });
    try {
      await act(async () => { btn.click(); });
      const alert = document.querySelector('[role="alert"]')!.textContent!;
      expect(alert).toContain('Interval invalid');
      expect(alert).not.toContain('bad interval');
    } finally {
      await act(async () => { await i18n.changeLanguage('en'); });
    }
  });

  it('shows any other server error inline', async () => {
    setUpdatePolicy.mockRejectedValue(new ApiError(403, 'Not allowed here'));
    render(<MachineCard machine={MACHINE} onConnect={vi.fn()} />);
    type(intervalInput()!, '30m');
    await act(async () => { saveBtn()!.click(); });
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('Not allowed here');
  });
});
