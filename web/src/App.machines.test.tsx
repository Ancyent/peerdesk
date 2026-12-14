// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import i18n from './i18n';
import { api, ApiError, type MachineOut } from './api/client';
import App from './App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./theme/useThemeRuntime', () => ({ useThemeRuntime: () => {} }));
const auth = vi.hoisted(() => ({
  user: { id: 'u', name: 'Ana', email: 'ana@example.com' }, accessToken: 'tok', loading: false, role: 'admin', activeAccountId: 'a',
  accounts: [], logout: () => {}, switchAccount: () => {}, setSessionActive: () => {},
}));
vi.mock('./auth/useAuth', () => ({ useAuth: () => auth }));
vi.mock('./viewer/SessionPage', () => ({
  SessionPage: ({ peerId, machine, onClose }: { peerId: string; machine: MachineOut | null; onClose: () => void }) => (
    <button onClick={onClose}>session {peerId} {machine?.name ?? 'bare'}</button>
  ),
}));

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const machine = (id: string, name: string, peer: string, over: Partial<MachineOut> = {}): MachineOut => ({
  id, name, peer_id: peer, os: 'Linux', is_online: false, last_seen_at: ago(1), created_at: ago(400),
  company_id: null, location_id: null, group_id: null, approval_status: 'approved', api_key_id: null, has_saved_password: false,
  auto_update: true, update_check_interval: '24h', uninstalled_at: null, agent_version: '0.6.19', ...over,
});
const RECEPTION = machine('m1', 'Reception', '111111111', { is_online: true, company_id: 'c1', location_id: 'l1', api_key_id: 'k1', has_saved_password: true });
const LAPTOP = machine('m2', 'Laptop', '222222222');
const WAITING = machine('m3', 'Kiosk', '333333333', { approval_status: 'pending', is_online: true, api_key_id: 'k1' });
const OLD1 = machine('m4', 'Old one', '444444444', { last_seen_at: ago(40) });
const OLD2 = machine('m5', 'Old two', '555555555', { last_seen_at: ago(50) });
const GONE = machine('m6', 'Gone', '666666666', { uninstalled_at: ago(2) });

let list: MachineOut[];
let root: Root;
let host: HTMLDivElement;
const render = () => root.render(<NotifyProvider><ConfirmProvider><App /></ConfirmProvider></NotifyProvider>);
async function open(path: string) {
  window.history.replaceState({}, '', path);
  await act(async () => { render(); });
}
const body = () => document.body.textContent!;
const menu = () => [...document.querySelectorAll('nav a')].map(a => a.textContent);
const names = () => [...document.querySelectorAll('[data-pd-row-name] > span:first-child')].map(n => n.textContent);
const named = (name: string) => [...document.querySelectorAll<HTMLElement>('button, a')]
  .find(b => (b.getAttribute('aria-label') ?? b.textContent!.trim()) === name);
const click = async (name: string) => {
  const el = named(name);
  if (!el) throw new Error(`nothing is called "${name}"`);
  await act(async () => { el.click(); });
};
const pick = (text: string) => act(async () => {
  [...document.querySelectorAll<HTMLElement>('nav a')].find(a => a.textContent!.startsWith(text))!.click();
});
const accept = () => act(async () => { document.querySelector<HTMLElement>('[data-testid="confirm-accept"]')!.click(); });
const type = (value: string, input = document.querySelector<HTMLInputElement>('main input')!) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const details = (peer: string) => act(async () => { document.querySelector<HTMLElement>(`[data-peer="${peer}"]`)!.click(); });

beforeEach(async () => {
  await i18n.changeLanguage('en');
  Object.assign(auth, { role: 'admin', activeAccountId: 'a' });
  localStorage.clear(); sessionStorage.clear();
  list = [RECEPTION, LAPTOP, WAITING, OLD1, OLD2, GONE];
  vi.spyOn(api.machines, 'list').mockImplementation(async () => list);
  vi.spyOn(api.companies, 'list').mockResolvedValue([{ id: 'c1', name: 'Acme' }] as never);
  vi.spyOn(api.locations, 'list').mockResolvedValue([{ id: 'l1', name: 'Front desk', company_id: 'c1' }] as never);
  vi.spyOn(api.groups, 'list').mockResolvedValue([{ id: 'g1', name: 'Tills', location_id: 'l1' }] as never);
  vi.spyOn(api.releases, 'latest').mockResolvedValue({ tag_name: 'v0.6.19', html_url: '', assets: [] });
  vi.spyOn(api.accountSettings, 'get').mockResolvedValue({ inactive_after_days: 30 });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.useRealTimers(); });

describe('the lists on the left', () => {
  it('hold every machine once where it belongs, and the pages under them', async () => {
    await open('/machines');
    expect(menu()).toEqual([
      'Recent0', 'Online1', 'All machines4', 'Waiting for approval1', 'Inactive2', 'Uninstalled1', 'Acme1', 'Front desk1', 'Tills0', 'No place3',
      'Team', 'Organization', 'API keys', 'Download PeerDesk', 'Appearance', 'Account settings',
    ]);
    expect(names()).toEqual(['Laptop', 'Old one', 'Old two', 'Reception']);
    await pick('Online');
    expect(names()).toEqual(['Reception']);
    expect(window.location.search).toBe('?list=online');
    await pick('Front desk');
    expect(document.querySelector('main h2')!.textContent).toBe('Acme / Front desk');
  });

  it('follow Back, and an address opens its list', async () => {
    await open('/machines?list=uninstalled');
    expect(names()).toEqual(['Gone']);
    await pick('Online');
    await act(async () => {
      window.history.replaceState({}, '', '/machines?list=inactive');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(names()).toEqual(['Old one', 'Old two']);
  });

  it('picking a list again starts it afresh', async () => {
    await open('/machines?list=all');
    await type('recep');
    expect(names()).toEqual(['Reception']);
    await pick('All machines');
    expect(names()).toHaveLength(4);
  });
});

describe('connecting', () => {
  it('by name, from the search field, and is kept under Recent', async () => {
    await open('/machines');
    await type('recep');
    await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(window.location.pathname).toBe('/viewer/m1');
    await click('session 111111111 Reception');
    expect(menu()[0]).toBe('Recent1');
    expect(names()).toEqual(['Reception']);
  });

  it('to an ID the account does not have', async () => {
    await open('/machines');
    await type('999888777');
    await act(async () => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(window.location.pathname).toBe('/viewer/999888777');
    await click('session 999888777 bare');
    expect(body()).toContain('999 888 777');
  });

  it('leaves a ctrl-click to the browser, with no session here', async () => {
    await open('/machines');
    const link = named('Connect to Reception') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/viewer/m1');
    const e = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    // The page would follow it; this one must only not be handled.
    document.addEventListener('click', ev => ev.preventDefault(), { once: true });
    let handled = true;
    link.parentElement!.addEventListener('click', ev => { handled = ev.defaultPrevented; }, { once: true });
    await act(async () => { link.dispatchEvent(e); });
    expect(handled).toBe(false);
    expect(body()).not.toContain('session');
  });
});

describe('machines to decide about', () => {
  it('can be let in', async () => {
    const approve = vi.spyOn(api.machines, 'approve').mockResolvedValue({} as never);
    await open('/machines?list=pending');
    await click('Approve: Kiosk');
    expect(approve).toHaveBeenCalledWith('tok', 'm3');
    expect(document.querySelector('main h1')!.textContent).toBe('Waiting for approval');
    expect(body()).toContain('No machine is waiting');
    expect(menu()).toContain('All machines5');
  });

  it('are asked about before they are turned down', async () => {
    const deny = vi.spyOn(api.machines, 'deny').mockResolvedValue({} as never);
    await open('/machines?list=pending');
    await click('Deny: Kiosk');
    await act(async () => { document.querySelector<HTMLElement>('[data-testid="confirm-cancel"]')!.click(); });
    expect(deny).not.toHaveBeenCalled();
    await click('Deny: Kiosk');
    await accept();
    expect(deny).toHaveBeenCalledWith('tok', 'm3');
    expect(menu()).toContain('Rejected1');
  });

  it('say why when it fails', async () => {
    vi.spyOn(api.machines, 'approve').mockRejectedValue(new Error('boom'));
    await open('/machines?list=pending');
    await click('Approve: Kiosk');
    expect(body()).toContain('Could not approve the machine');
    expect(names()).toEqual(['Kiosk']);
  });

  it('Delete all takes exactly what was shown, and says what stayed', async () => {
    const cleanup = vi.spyOn(api.machines, 'cleanup').mockResolvedValue({ deleted: ['m4'] });
    await open('/machines?list=inactive');
    await click('Delete all (2)');
    // One more goes quiet while the question is on the screen.
    list = [...list, machine('m7', 'Old three', '777777777', { last_seen_at: ago(60) })];
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(names()).toHaveLength(3);
    await accept();
    expect(cleanup).toHaveBeenCalledWith('tok', 'inactive', ['m4', 'm5']);
    expect(body()).toContain('1 machine deleted');
    expect(body()).toContain('1 skipped');
  });

  it('Delete all keeps to the search', async () => {
    const cleanup = vi.spyOn(api.machines, 'cleanup').mockResolvedValue({ deleted: ['m5'] });
    await open('/machines?list=inactive');
    await type('two');
    await click('Delete all (1)');
    await accept();
    expect(cleanup).toHaveBeenCalledWith('tok', 'inactive', ['m5']);
  });

  it('offer a member nothing the server refuses', async () => {
    auth.role = 'member';
    await open('/machines?list=pending');
    expect(named('Approve: Kiosk')).toBeUndefined();
    expect(menu()).not.toContain('Team');
    expect(menu()).not.toContain('API keys');
    await pick('Uninstalled');
    expect(named('Remove: Gone')).toBeUndefined();
    expect(named('Delete all (1)')).toBeUndefined();
    await pick('All machines');
    await details('111111111');
    expect(named('Delete machine')).toBeUndefined();
    expect(named('Forget')).toBeDefined();
  });

  it('take a member who follows an address for administrators to the machines', async () => {
    auth.role = 'member';
    await open('/api-keys');
    expect(names()).toContain('Reception');
  });
});

describe('a machine\'s details', () => {
  it('keep an interval being typed through a refresh, and save it', async () => {
    const set = vi.spyOn(api.machines, 'setUpdatePolicy').mockResolvedValue({ ...RECEPTION, update_check_interval: '7d' });
    await open('/machines');
    await details('111111111');
    const field = () => document.querySelector<HTMLInputElement>('[data-pd-details] input:not([type="checkbox"])')!;
    expect(field().value).toBe('24h');
    await type('7', field());
    list = list.map(m => ({ ...m }));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(field().value).toBe('7');
    await click('Save');
    expect(body()).toContain('From 5m to 90d');
    expect(set).not.toHaveBeenCalled();
    await type('7d', field());
    await click('Save');
    expect(set).toHaveBeenCalledWith('tok', 'm1', { update_check_interval: '7d' });
    expect(field().value).toBe('7d');
  });

  it('stay closed when a machine that was gone comes back', async () => {
    await open('/machines');
    await details('222222222');
    const look = () => act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    const all = list;
    list = all.filter(m => m.id !== 'm2');
    await look();
    expect(document.querySelector('[data-pd-details]')).toBeNull();
    list = all;
    await look();
    expect(names()).toContain('Laptop');
    expect(document.querySelector('[data-pd-details]')).toBeNull();
  });

  it('never leave the keyboard nowhere', async () => {
    vi.spyOn(api.machines, 'clearSavedPassword').mockResolvedValue(undefined as never);
    vi.spyOn(api.machines, 'approve').mockResolvedValue(undefined as never);
    await open('/machines');
    await details('111111111');
    await act(async () => { named('Forget')!.focus(); });
    await click('Forget');
    const panel = document.querySelector('[data-pd-details]')!;
    expect(document.activeElement).toBe(panel);
    await act(async () => { panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.activeElement).toBe(document.querySelector('[data-peer="111111111"]'));
    await pick('Waiting');
    await act(async () => { named('Approve: Kiosk')!.focus(); });
    await click('Approve: Kiosk');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('delete it after asking, and close', async () => {
    const remove = vi.spyOn(api.machines, 'remove').mockResolvedValue(undefined as never);
    await open('/machines');
    await details('222222222');
    await click('Delete machine');
    expect(remove).not.toHaveBeenCalled();
    await accept();
    expect(remove).toHaveBeenCalledWith('tok', 'm2');
    expect(body()).toContain('Machine deleted');
    expect(document.querySelector('[data-pd-details]')).toBeNull();
  });

  it('a list asked for before a deletion does not bring the machine back', async () => {
    vi.spyOn(api.machines, 'remove').mockResolvedValue(undefined as never);
    await open('/machines');
    let answer!: (l: MachineOut[]) => void;
    vi.mocked(api.machines.list).mockImplementationOnce(() => new Promise(r => { answer = r; }));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await details('222222222');
    await click('Delete machine');
    await accept();
    const before = list;
    list = list.filter(m => m.id !== 'm2');
    await act(async () => { answer(before); });
    expect(names()).not.toContain('Laptop');
  });
});

describe('the machines of one API key', () => {
  it('are all of them, with what each one waits for', async () => {
    await open('/machines?key=k1');
    expect(names()).toEqual(['Reception', 'Kiosk']);
    expect(named('Approve: Kiosk')).toBeDefined();
    expect(document.querySelector('[data-testid="toast"]')).toBeNull();
    await click('Show all');
    expect(names()).toHaveLength(4);
    expect(window.location.search).toBe('?list=all');
  });

  it('says so when the key has none here, and shows every machine', async () => {
    await open('/machines?key=nope');
    expect(names()).toHaveLength(4);
    expect(document.querySelectorAll('[data-testid="toast"]')).toHaveLength(1);
    expect(document.querySelector('[data-testid="key-filter-chip"]')).toBeNull();
  });
});

describe('what can change underneath', () => {
  it('a failed look keeps the list and says so', async () => {
    await open('/machines');
    vi.mocked(api.machines.list).mockRejectedValueOnce(new ApiError(500, 'down'));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(names()).toHaveLength(4);
    expect(body()).toContain('The server is not answering');
    await click('Try now');
    expect(body()).not.toContain('The server is not answering');
  });

  it('an answer that never comes is said, and asked for again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open('/machines');
    vi.mocked(api.machines.list).mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(body()).not.toContain('The server is not answering');
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(body()).toContain('The server is not answering');
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(body()).not.toContain('The server is not answering');
  });

  it('an address of a session without a machine is the list, kept fresh', async () => {
    await open('/viewer/');
    expect(names()).toHaveLength(4);
  });

  it('looks again by itself, but not during a session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open('/machines');
    const asked = vi.mocked(api.machines.list).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(vi.mocked(api.machines.list).mock.calls.length).toBe(asked + 1);
    await click('Connect to Reception');
    const during = vi.mocked(api.machines.list).mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(vi.mocked(api.machines.list).mock.calls.length).toBe(during);
  });

  it('another account starts with nothing of the last one', async () => {
    await open('/machines');
    await click('Connect to Reception');
    await click('session 111111111 Reception');
    expect(menu()[0]).toBe('Recent1');
    list = [machine('x1', 'Elsewhere', '888888888')];
    auth.activeAccountId = 'b';
    await act(async () => { render(); });
    expect(menu()[0]).toBe('Recent0');
    expect(names()).toEqual(['Elsewhere']);
    expect(body()).not.toContain('Reception');
  });
});

describe('the organization page', () => {
  it('says it is loading, then shows the machines in the same table', async () => {
    let answer!: () => void;
    vi.mocked(api.machines.list).mockImplementationOnce(() => new Promise(r => { answer = () => r(list); }));
    await open('/organization');
    expect(body()).toContain('Loading your machines');
    expect(body()).not.toContain('No machines in this section');
    await act(async () => { answer(); });
    expect(document.querySelector('main h1')!.textContent).toBe('All machines');
    expect(names()).toHaveLength(6);
  });
});

describe('editing a machine', () => {
  const field = (label: string) => {
    const l = [...document.querySelectorAll('[data-pd-edit] label')].find(e => e.textContent === label);
    return l && document.getElementById(l.getAttribute('for')!) as HTMLInputElement & HTMLSelectElement;
  };
  const choose = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(field('Place'), value);
    field('Place')!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const spies = () => ({
    rename: vi.spyOn(api.machines, 'rename').mockImplementation(async (_t, _id, name) => ({ ...LAPTOP, name })),
    place: vi.spyOn(api.placement, 'set').mockResolvedValue({ ...LAPTOP, company_id: 'c1', location_id: 'l1', group_id: 'g1', group_name: 'Tills' }),
    password: vi.spyOn(api.machines, 'saveSavedPassword').mockResolvedValue(undefined),
  });

  it('saves the name, the group and the password, and only what changed', async () => {
    const { rename, place, password } = spies();
    await open('/machines/all');
    await details(LAPTOP.peer_id);
    await click('Edit');
    expect(document.activeElement).toBe(field('Name'));
    expect([...field('Place')!.options].map(o => o.textContent)).toEqual(['No place', 'Acme', 'Acme / Front desk', 'Acme / Front desk / Tills']);

    await type('  Boss laptop ', field('Name')!);
    await click('Save');
    expect(rename).toHaveBeenCalledWith('tok', 'm2', 'Boss laptop');
    expect(place).not.toHaveBeenCalled();
    expect(password).not.toHaveBeenCalled();

    list = list.map(m => (m.id === 'm2' ? { ...m, name: 'Boss laptop' } : m));
    await click('Edit');
    await choose('group:g1');
    await type('s3cret', field('Saved password')!);
    list = list.map(m => (m.id === 'm2' ? { ...m, company_id: 'c1', location_id: 'l1', group_id: 'g1', group_name: 'Tills', has_saved_password: true } : m));
    await click('Save');
    expect(rename).toHaveBeenCalledTimes(1);
    expect(place).toHaveBeenCalledWith('tok', 'm2', { company_id: 'c1', location_id: 'l1', group_id: 'g1' });
    expect(password).toHaveBeenCalledWith('tok', 'm2', 's3cret');
    expect(document.querySelector('[data-pd-edit]')).toBeNull();
    expect(document.querySelector('[data-pd-details] dl')!.textContent).toContain('GroupTills');
  });

  it('keeps the form open when a part fails, and then sends only the rest', async () => {
    const { rename, password } = spies();
    password.mockRejectedValueOnce(new ApiError(500, 'down'));
    await open('/machines/all');
    await details(LAPTOP.peer_id);
    await click('Edit');
    await type('Boss laptop', field('Name')!);
    await type('s3cret', field('Saved password')!);
    list = list.map(m => (m.id === 'm2' ? { ...m, name: 'Boss laptop' } : m));
    await click('Save');
    expect(document.querySelector('[data-pd-edit] [role="alert"]')!.textContent).toContain('Not everything was saved');
    await click('Save');
    expect(rename).toHaveBeenCalledTimes(1);
    expect(password).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-pd-edit]')).toBeNull();
  });

  it('leaves a member their own password only', async () => {
    auth.role = 'member';
    spies();
    await open('/machines/all');
    await details(LAPTOP.peer_id);
    await click('Edit');
    expect(field('Name')).toBeUndefined();
    expect(field('Place')).toBeUndefined();
    expect(field('Saved password')).toBeDefined();
  });

  it('Escape leaves the form, not the details', async () => {
    await open('/machines/all');
    await details(LAPTOP.peer_id);
    await click('Edit');
    await act(async () => { field('Name')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.querySelector('[data-pd-edit]')).toBeNull();
    expect(document.querySelector('[data-pd-details]')).not.toBeNull();
  });

  it('marks a machine with an older version, and no other', async () => {
    list = [RECEPTION, { ...LAPTOP, agent_version: '0.6.9' }];
    await open('/machines/all');
    const marks = [...document.querySelectorAll('tbody [data-pd-newer]')];
    expect(marks.map(m => m.closest('td')!.textContent)).toEqual(['0.6.9newer: 0.6.19']);
  });
});
