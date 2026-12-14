// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import { buildPickerNodes } from '@pd/machines';
import i18n from '../i18n';
import { HomeScreen } from './HomeScreen';
import { DEFAULT_SETTINGS, type AgentStatus } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const agentStatus = vi.hoisted(() => ({ current: null as unknown }));
const settings = vi.hoisted(() => ({ access_mode: 'full', updateSetting: vi.fn() }));
vi.mock('../context/AppContext', () => ({
  useAgentContext: () => ({ status: agentStatus.current, loading: false, start: vi.fn(), refresh: vi.fn() }),
  useSettingsContext: () => ({ settings: { ...DEFAULT_SETTINGS, access_mode: settings.access_mode }, updateSetting: settings.updateSetting }),
}));
const auth = vi.hoisted(() => ({ user: null as unknown, ensureFreshToken: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));
const server = vi.hoisted(() => ({ reachable: true as boolean | null, check: vi.fn() }));
vi.mock('../hooks/useServerReachable', () => ({ useServerReachable: () => server }));
const list = vi.hoisted(() => ({ machines: [] as unknown[], places: [] as unknown[], status: 'signedOut', refresh: vi.fn(), isAdmin: false, latest: null, loadPlaces: vi.fn(async () => []), rename: vi.fn(), place: vi.fn(), savePassword: vi.fn(), forgetPassword: vi.fn(), setAutoUpdate: vi.fn() }));
vi.mock('../machines/MachinesContext', () => ({ useMachineList: () => list }));

const BASE: AgentStatus = {
  running: true,
  peer_id: '123456789',
  approval_status: 'approved',
  server_url: 'http://example.test',
  access_mode: 'full',
  password: 'abc123',
  password_set: true,
  own_password: false,
  both_passwords: false,
  managed_by_service: null,
};

const MANAGED_EN = 'Managed by the PeerDesk service. The password is set by your administrator.';
const STOPPED_EN = 'The PeerDesk service is not running.';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const onConnect = vi.fn();
const onSignIn = vi.fn();
const onSettings = vi.fn();

function render(status: AgentStatus = BASE) {
  agentStatus.current = status;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider><ConfirmProvider><HomeScreen onConnect={onConnect} onSignIn={onSignIn} onSettings={onSettings} /></ConfirmProvider></NotifyProvider>); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  vi.mocked(invoke).mockReset();
  [onConnect, onSignIn, onSettings, settings.updateSetting, server.check, list.refresh, list.forgetPassword, list.setAutoUpdate].forEach(f => f.mockReset());
  localStorage.clear();
  settings.access_mode = 'full';
  server.reachable = true;
  auth.user = null;
  Object.assign(list, { machines: [], places: [], status: 'signedOut', isAdmin: false });
});

const text = () => document.body.textContent ?? '';
const resetButton = () => document.body.querySelector('button[aria-label="Make a new password"]');
const copyButton = () => document.body.querySelector('button[aria-label="Copy ID and password"]') as HTMLButtonElement;
const flushAll = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const accessSelect = () => document.body.querySelector('select') as HTMLSelectElement | null;

describe('HomeScreen and the Windows service', () => {
  it('shows service-managed notice and hides reset when managed_by_service is "running"', () => {
    render({ ...BASE, password: null, managed_by_service: 'running' });
    expect(text()).toContain('123 456 789');
    expect(text()).toContain(MANAGED_EN);
    expect(text()).not.toContain(STOPPED_EN);
    expect(resetButton()).toBeNull();
    expect(accessSelect()).toBeNull();
  });

  it('shows stopped warning when "stopped"', () => {
    render({ ...BASE, running: false, password: null, managed_by_service: 'stopped' });
    expect(text()).toContain(MANAGED_EN);
    expect(text()).toContain(STOPPED_EN);
    expect(resetButton()).toBeNull();
  });

  it('shows the managed notice even before the service has reported an ID', () => {
    render({ ...BASE, peer_id: '', password: null, managed_by_service: 'running' });
    expect(text()).toContain(MANAGED_EN);
    expect(text()).not.toContain('PeerDesk is not running here');
  });

  it('unchanged when null', () => {
    render(BASE);
    expect(text()).toContain('123 456 789');
    expect(text()).not.toContain(MANAGED_EN);
    expect(text()).not.toContain(STOPPED_EN);
    expect(resetButton()).not.toBeNull();
    expect(accessSelect()).not.toBeNull();
  });

  it('the notice resolves from the settings namespace too (AccountSettings, PermissionsSettings)', () => {
    expect(i18n.getFixedT('en', 'settings')('home:serviceManaged')).toBe(MANAGED_EN);
    const ro = i18n.getFixedT('ro', 'settings')('home:serviceManaged');
    expect(ro).toBe(i18n.getFixedT('ro', 'home')('serviceManaged'));
    expect(ro).not.toBe(MANAGED_EN);
  });
});

describe('HomeScreen password reset', () => {
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const REPLACE_TITLE_EN = 'Stop using your own password?';

  it('generates a new password at once while the generated one is in use', async () => {
    vi.mocked(invoke).mockResolvedValue('newpw234');
    render(BASE);
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flush();
    expect(text()).not.toContain(REPLACE_TITLE_EN);
    expect(invoke).toHaveBeenCalledWith('reset_password', { keepOwn: false });
    expect(text()).toContain('newpw234');
  });

  it('asks before replacing a permanent password, and keeps it on cancel', async () => {
    render({ ...BASE, password: null, own_password: true });
    expect(text()).toContain('Your own password (not shown)');
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flush();
    expect(text()).toContain(REPLACE_TITLE_EN);
    await act(async () => { (document.body.querySelector('[data-testid="confirm-cancel"]') as HTMLButtonElement).click(); });
    await flush();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('shows the temporary one beside a permanent one, and makes a new one without touching that', async () => {
    vi.mocked(invoke).mockResolvedValue('newpw234');
    render({ ...BASE, own_password: true, both_passwords: true });
    expect(text()).toContain(BASE.password);
    expect(text()).toContain('Your own password works too.');
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flush();
    expect(text()).not.toContain(REPLACE_TITLE_EN);
    expect(invoke).toHaveBeenCalledWith('reset_password', { keepOwn: true });
    expect(text()).toContain('newpw234');
  });

  it('replaces a permanent password once confirmed', async () => {
    vi.mocked(invoke).mockResolvedValue('newpw234');
    render({ ...BASE, password: null, own_password: true });
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flush();
    await act(async () => { (document.body.querySelector('[data-testid="confirm-accept"]') as HTMLButtonElement).click(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith('reset_password', { keepOwn: false });
  });
});

describe('This PC', () => {
  const tone = () => document.body.querySelector('[data-tone]') as HTMLElement;

  it('names every icon-only button', () => {
    render();
    const unnamed = [...document.body.querySelectorAll('button')].filter(b => !b.textContent?.trim() && !b.getAttribute('aria-label'));
    expect(unnamed).toEqual([]);
  });

  it('hides the password on request and remembers that', () => {
    render();
    expect(text()).toContain('abc123');
    act(() => { (document.body.querySelector('button[aria-label="Hide password"]') as HTMLButtonElement).click(); });
    expect(text()).not.toContain('abc123');
    act(() => { root!.unmount(); });
    container!.remove();
    render();
    expect(text()).not.toContain('abc123');
  });

  it('says what the server connection is, worst news first', () => {
    render();
    expect(tone().dataset.tone).toBe('ok');
    expect(tone().textContent).toBe('Connected to example.test');
  });

  it.each([
    ['denied', true, 'bad', 'rejected this PC'],
    ['pending', false, 'bad', 'No connection to example.test'],
    ['pending', true, 'warn', 'Waiting for your administrator'],
    ['approved', false, 'bad', 'No connection to example.test'],
    ['approved', null, 'idle', 'Connecting to example.test'],
  ] as const)('shows approval %s with reachable %s as %s', (approval_status, reachable, want, words) => {
    server.reachable = reachable;
    render({ ...BASE, approval_status });
    expect(tone().dataset.tone).toBe(want);
    expect(tone().textContent).toContain(words);
  });

  it('changes the access level', () => {
    render();
    const select = accessSelect()!;
    act(() => { select.value = 'view_only'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(settings.updateSetting).toHaveBeenCalledWith('access_mode', 'view_only');
  });

  it('offers no password to hand out while access is off', () => {
    settings.access_mode = 'no_incoming';
    render();
    expect(text()).toContain('Access is off');
    expect(text()).not.toContain('abc123');
    expect(copyButton()).toBeNull();
    expect(accessSelect()!.value).toBe('no_incoming');
  });

  it.each([['', 'approved'], ['123456789', 'approved'], ['123456789', 'denied']] as const)(
    'offers to start, and never says connected, when the host is not running (ID "%s", %s)', (peer_id, approval_status) => {
      render({ ...BASE, running: false, peer_id, approval_status });
      expect(text()).toContain('PeerDesk is not running here');
      expect([...document.body.querySelectorAll('button')].some(b => b.textContent === 'Start')).toBe(true);
      expect(text()).not.toContain('Connected to');
      expect(text()).not.toContain('abc123');
      expect(tone()?.dataset.tone).toBe(approval_status === 'denied' ? 'bad' : undefined);
    });

  it('does not say connected while the Windows service is stopped', () => {
    render({ ...BASE, running: false, password: null, managed_by_service: 'stopped' });
    expect(text()).toContain(STOPPED_EN);
    expect(text()).not.toContain('Connected to');
  });

  it('opens who can use this PC from Details, with the settings one step further', async () => {
    vi.mocked(invoke).mockResolvedValue([]);
    render();
    const press = (label: string) => act(async () => { [...document.body.querySelectorAll('button')].find(b => b.textContent === label)!.click(); });
    await press('Details');
    expect(document.body.querySelector('h1')?.textContent).toBe('Who can use this PC');
    expect(document.body.querySelector('nav [aria-current]')).toBeNull();
    await press('Only watch');
    expect(settings.updateSetting).toHaveBeenCalledWith('access_mode', 'view_only');
    await press('Set up');
    expect(onSettings).toHaveBeenCalledWith('access');
    await act(async () => { document.body.querySelector<HTMLElement>('[data-pd-nav-item]')!.click(); });
    expect(document.body.querySelector('h1')?.textContent).toBe('Connect to a machine');
  });

  it('shows who is connected and ends it', async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    const visitor = { remote_ip: '203.0.113.7', name: null, since: Date.now() / 1000 - 12 * 60 - 5, control: true, paused: false };
    agentStatus.current = BASE;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const show = (v: typeof visitor | null) => act(async () => {
      root!.render(<NotifyProvider><ConfirmProvider><HomeScreen visitor={v} onConnect={onConnect} onSignIn={onSignIn} onSettings={onSettings} /></ConfirmProvider></NotifyProvider>);
    });
    await show(visitor);
    expect(text()).toContain('Connected nowFor 12 min');
    await act(async () => { [...document.body.querySelectorAll('button')].find(b => b.textContent === 'End')!.click(); });
    expect(invoke).toHaveBeenCalledWith('end_visitor_session');
    await show(null);
    expect(text()).not.toContain('Connected now');
  });
});

describe('Connecting', () => {
  const machine = (over: object) => ({
    id: 'm', peer_id: '987654321', name: 'Reception PC', os: 'Windows 11', is_online: true, last_seen_at: null,
    company_id: 'c1', location_id: 'l1', approval_status: 'approved', agent_version: '0.6.19', uninstalled_at: null, ...over,
  });
  const signIn = () => {
    auth.user = { id: 'u', email: 'ana@example.com', name: 'Ana' };
    Object.assign(list, {
      status: 'ready',
      places: buildPickerNodes([{ id: 'c1', name: 'Acme' }], { c1: [{ id: 'l1', name: 'Main office' }, { id: 'l9', name: 'Empty place' }] }, { l1: [{ id: 'g1', name: 'Tills' }] }),
      machines: [machine({}), machine({ peer_id: '778402615', name: 'Ana laptop', is_online: false, company_id: null, location_id: null })],
    });
  };
  const field = () => document.body.querySelector('input') as HTMLInputElement;
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  const enter = () => act(() => { document.body.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  const named = (name: string) => [...document.body.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name);
  const nav = () => [...document.body.querySelectorAll('[data-pd-nav-item]')].map(b => b.textContent);
  const rowNames = () => [...document.body.querySelectorAll('tbody th > div')].map(c => c.textContent);

  it('works signed out: an ID connects, and is kept under Recent', () => {
    render();
    expect(nav()).toEqual(['Recent0']);
    type('987654321');
    expect(field().value).toBe('987 654 321');
    expect(text()).toContain('Press Enter to connect to 987 654 321.');
    enter();
    expect(onConnect).toHaveBeenCalledWith('987654321', undefined);
    expect(field().value, 'the list is there on the way back').toBe('');
    expect(rowNames()).toEqual(['987 654 321']);
    expect(text()).not.toContain('Online');
    act(() => { named('Sign in')!.click(); });
    expect(onSignIn).toHaveBeenCalled();
  });

  it('does nothing on Enter for half an ID', () => {
    render();
    type('98765');
    expect(text()).toContain('Digits left: 4');
    enter();
    expect(onConnect).not.toHaveBeenCalled();
  });

  it('lists the account and connects by name', () => {
    signIn();
    render();
    expect(nav()).toEqual(['Recent0', 'Online1', 'All machines2', 'Acme1', 'Main office1', 'Tills0', 'Empty place0', 'No place1']);
    expect(rowNames()).toEqual(['Ana laptop778 402 615', 'Reception PC987 654 321']);
    expect(named('Connect to Ana laptop'), 'offline: no button').toBeUndefined();
    type('recep');
    enter();
    expect(onConnect).toHaveBeenCalledWith('987654321', undefined);
  });

  it('shows the organization as a tree: a company holds what is in its locations', () => {
    signIn();
    render();
    act(() => { named('Acme1')!.click(); });
    expect(rowNames()).toEqual(['Reception PC987 654 321']);
    act(() => { named('Tills0')!.click(); });
    expect(text()).toContain('Acme / Main office / Tills');
    expect(text()).toContain('No machines here');
    act(() => { named('No place1')!.click(); });
    expect(rowNames()).toEqual(['Ana laptop778 402 615']);
  });

  it('folds a branch and keeps it folded', () => {
    signIn();
    render();
    act(() => { named('What is in Acme')!.click(); });
    const folded = ['Recent0', 'Online1', 'All machines2', 'Acme1', 'No place1'];
    expect(nav()).toEqual(folded);
    act(() => { root!.unmount(); });
    render();
    expect(nav()).toEqual(folded);
    expect(named('What is in Acme')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens and closes the details, giving the focus back', () => {
    signIn();
    render();
    const row = () => document.body.querySelector('[data-peer="987654321"]') as HTMLButtonElement;
    act(() => { row().click(); });
    const details = document.body.querySelector('[data-pd-details]')!;
    expect(details.textContent).toContain('Main office');
    expect(details.textContent).toContain('0.6.19');
    expect(document.activeElement).toBe(details);
    act(() => { details.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.body.querySelector('[data-pd-details]')).toBeNull();
    expect(document.activeElement).toBe(row());
  });

  it('explains why an offline machine cannot be connected to from its details', () => {
    signIn();
    render();
    act(() => { (document.body.querySelector('[data-peer="778402615"]') as HTMLButtonElement).click(); });
    const details = document.body.querySelector('[data-pd-details]')!;
    expect(details.textContent).toContain('Type its full ID to try anyway');
    expect([...details.querySelectorAll('button')].find(b => b.textContent === 'Connect')!.disabled).toBe(true);
  });

  const openDetails = () => {
    act(() => { (document.body.querySelector('[data-peer="987654321"]') as HTMLButtonElement).click(); });
    return document.body.querySelector('[data-pd-details]')!;
  };

  it('forgets a saved password, and says when it could not', async () => {
    signIn();
    Object.assign(list, { machines: [machine({ has_saved_password: true })] });
    list.forgetPassword.mockRejectedValueOnce(new Error('500'));
    render();
    expect(openDetails().textContent).toContain('Connects without asking.');
    act(() => { named('Forget')!.click(); });
    await flushAll();
    expect(list.forgetPassword).toHaveBeenCalledWith('m');
    expect(text()).toContain('The password could not be forgotten');
  });

  it('lets an admin change automatic updates, and puts the switch back when refused', async () => {
    signIn();
    Object.assign(list, { machines: [machine({ auto_update: true })], isAdmin: true });
    let refuse!: () => void;
    list.setAutoUpdate.mockReturnValueOnce(new Promise((_, reject) => { refuse = () => reject(new Error('403')); }));
    render();
    const toggle = () => document.body.querySelector('[data-pd-details] [role="switch"]') as HTMLButtonElement;
    expect(openDetails().textContent).toContain('None. You type it each time.');
    act(() => { toggle().click(); });
    expect(list.setAutoUpdate).toHaveBeenCalledWith('m', false);
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    await act(async () => { refuse(); });
    await flushAll();
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(text()).toContain('The update setting could not be changed');
  });

  it('only tells everyone else, and says nothing a server did not', () => {
    signIn();
    Object.assign(list, { machines: [machine({ auto_update: false })] });
    render();
    const details = openDetails();
    expect(details.querySelector('[role="switch"]')).toBeNull();
    expect(details.textContent).toContain('Off. An administrator can change it.');
    act(() => { root!.unmount(); }); container!.remove();
    Object.assign(list, { machines: [machine({})] });
    render();
    expect(openDetails().textContent).not.toContain('Update PeerDesk by itself');
  });

  it('offers no sign-in where there is no server to sign in to', () => {
    render({ ...BASE, server_url: null });
    expect(named('Sign in')).toBeUndefined();
  });

  it('claims nothing about machines while the server is down, and retries on request', () => {
    signIn();
    server.reachable = false;
    render();
    expect(text()).toContain('The server is not answering');
    expect([...document.body.querySelectorAll('tbody td')].some(c => c.textContent === 'Online')).toBe(false);
    expect(named('Connect to Ana laptop'), 'last seen offline is old news').toBeDefined();
    act(() => { named('Try now')!.click(); });
    expect(server.check).toHaveBeenCalled();
    expect(list.refresh).toHaveBeenCalled();
  });
});

describe('HomeScreen feedback', () => {
  const writeText = vi.fn();
  beforeEach(() => {
    writeText.mockReset();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  it('says so when generating a new password fails', async () => {
    vi.mocked(invoke).mockRejectedValue('agent unreachable');
    render(BASE);
    await act(async () => { (resetButton() as HTMLButtonElement).click(); });
    await flushAll();
    expect(text()).toContain('Could not generate a new password');
  });

  it('copies the ID and password together, and confirms', async () => {
    writeText.mockResolvedValue(undefined);
    render(BASE);
    await act(async () => { copyButton().click(); });
    await flushAll();
    expect(writeText).toHaveBeenCalledWith('PeerDesk ID: 123 456 789\nPassword: abc123');
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe('Copied');
  });

  it('says so when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    render(BASE);
    await act(async () => { copyButton().click(); });
    await flushAll();
    expect(text()).toContain('Could not copy to the clipboard');
  });
});
