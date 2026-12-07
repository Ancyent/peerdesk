// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider, ConfirmProvider } from '@pd/ui';
import '../i18n';

const list = vi.fn();
const cleanup = vi.fn();
const remove = vi.fn();
let role = 'admin';

vi.mock('../api/client', () => ({
  api: {
    machines: {
      list: (...a: unknown[]) => list(...a),
      listByStatus: () => Promise.resolve([]),
      cleanup: (...a: unknown[]) => cleanup(...a),
      remove: (...a: unknown[]) => remove(...a),
      approve: vi.fn(), deny: vi.fn(), clearSavedPassword: vi.fn(),
    },
    accountSettings: { get: () => Promise.resolve({ inactive_after_days: 30 }) },
  },
  ApiError: class ApiError extends Error {},
}));
vi.mock('../auth/useAuth', () => ({ useAuth: () => ({ accessToken: 'test-token', role }) }));

import { MachinesPage } from './MachinesPage';

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const base = { approval_status: 'approved', os: 'linux', created_at: ago(400 * DAY), has_saved_password: false,
  auto_update: true, update_check_interval: '24h', agent_version: null };
const ONLINE_BUT_MARKED = { ...base, id: 'a', name: 'alpha', peer_id: '111111111', is_online: true, last_seen_at: ago(0), uninstalled_at: ago(DAY) };
const GONE = { ...base, id: 'u', name: 'gone-box', peer_id: '222222222', is_online: false, last_seen_at: ago(DAY), uninstalled_at: ago(DAY) };
const OLD1 = { ...base, id: 'i1', name: 'old-one', peer_id: '333333333', is_online: false, last_seen_at: ago(40 * DAY), uninstalled_at: null };
const OLD2 = { ...base, id: 'i2', name: 'old-two', peer_id: '444444444', is_online: false, last_seen_at: ago(50 * DAY), uninstalled_at: null };
const RECENT = { ...base, id: 'r', name: 'recent', peer_id: '555555555', is_online: false, last_seen_at: ago(2 * DAY), uninstalled_at: null };

let root: Root | null = null;

async function render() {
  const c = document.createElement('div');
  document.body.appendChild(c);
  root = createRoot(c);
  await act(async () => {
    root!.render(<NotifyProvider><ConfirmProvider><MachinesPage onConnect={() => {}} /></ConfirmProvider></NotifyProvider>);
  });
}
const buttons = () => [...document.querySelectorAll('button')];
const btn = (re: RegExp) => buttons().find(b => re.test(b.textContent ?? ''));
const names = () => [...document.querySelectorAll('[data-pd-machine] a')].map(a => a.textContent);
async function click(b: HTMLElement | undefined) { await act(async () => { b!.click(); }); }

afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  list.mockReset(); cleanup.mockReset(); remove.mockReset();
  role = 'admin';
});

describe('MachinesPage lifecycle tabs', () => {
  it('splits machines into Active, Inactive and Uninstalled', async () => {
    list.mockResolvedValue([ONLINE_BUT_MARKED, GONE, OLD1, OLD2, RECENT]);
    await render();
    expect(names().sort()).toEqual(['alpha', 'recent']);   // online one stays Active despite the mark
    await click(btn(/^Inactive \(2\)$/));
    expect(names().sort()).toEqual(['old-one', 'old-two']);
    await click(btn(/^Uninstalled \(1\)$/));
    expect(names()).toEqual(['gone-box']);
    expect(document.body.textContent).toContain('Uninstalled ·');
  });

  it('the remove button replaces Connect and deletes one machine', async () => {
    list.mockResolvedValue([GONE]);
    remove.mockResolvedValue(undefined);
    await render();
    await click(btn(/^Uninstalled/));
    expect(btn(/^Connect/)).toBeUndefined();
    await click(btn(/Remove from list/));
    await click(btn(/^Delete$/));
    expect(remove).toHaveBeenCalledWith('test-token', 'u');
  });

  it('Delete all sends exactly what the filtered tab shows', async () => {
    list.mockResolvedValue([OLD1, OLD2, RECENT]);
    cleanup.mockResolvedValue({ deleted: ['i2'] });
    await render();
    await click(btn(/^Inactive/));
    const search = document.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(search, 'two'); search.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(btn(/Delete all \(1\)/));
    await click(btn(/^Delete$/));
    expect(cleanup).toHaveBeenCalledWith('test-token', 'inactive', ['i2']);
  });

  it('Delete all says how many machines the server skipped', async () => {
    list.mockResolvedValue([OLD1, OLD2]);
    cleanup.mockResolvedValue({ deleted: ['i1'] });   // i2 came back meanwhile
    await render();
    await click(btn(/^Inactive/));
    await click(btn(/Delete all \(2\)/));
    await click(btn(/^Delete$/));
    expect(document.body.textContent).toContain('1 machine deleted');
    expect(document.body.textContent).toContain('1 skipped: it came back online or was reinstalled');
  });

  it('an empty Active tab does not claim there are no machines', async () => {
    list.mockResolvedValue([OLD1]);
    await render();
    expect(document.body.textContent).not.toContain('No machine registered');
    expect(document.body.textContent).toContain('No active machines');
  });

  it('Romanian empty state uses the right plural for a small threshold', async () => {
    const i18n = (await import('../i18n')).default;
    expect(i18n.t('machines:page.noInactive', { lng: 'ro', count: 7 })).toContain('7 zile');
    expect(i18n.t('machines:page.noInactive', { lng: 'ro', count: 30 })).toContain('30 de zile');
    expect(i18n.t('machines:page.noInactive', { lng: 'ro', count: 1 })).toContain('1 zi');
  });

  it('a member sees the tabs but no delete buttons', async () => {
    role = 'member';
    list.mockResolvedValue([GONE, OLD1]);
    await render();
    await click(btn(/^Uninstalled/));
    expect(btn(/Delete all/)).toBeUndefined();
    expect(btn(/Remove from list/)).toBeUndefined();
  });
});
