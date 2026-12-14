// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import i18n from '../i18n';
import { DEFAULT_SETTINGS, type AgentStatus } from '../types';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const on = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, cb: (e: { payload: unknown }) => void) => { on.set(name, cb); return () => on.delete(name); },
}));
const app = vi.hoisted(() => ({ status: {} as unknown, settings: {} as unknown, updateSetting: vi.fn() }));
vi.mock('../context/AppContext', () => ({
  useAgentContext: () => ({ status: app.status }),
  useSettingsContext: () => ({ settings: app.settings, updateSetting: app.updateSetting }),
}));

import { HostAccessPage } from './HostAccessPage';
import { HostBar } from './HostBar';
import { VisitorPointer } from './VisitorPointer';
import { trayItems } from './trayMenu';
import { formatDuration, formatWhen, type PastConnection, type Visitor } from './visitor';

const STATUS: AgentStatus = {
  running: true, peer_id: '123456789', approval_status: 'approved', server_url: 'http://example.test',
  access_mode: 'full', password: 'pw', password_set: true, own_password: false, both_passwords: true, managed_by_service: null,
};
const SINCE = Math.floor(Date.now() / 1000) - 26 * 60;
const VISITOR: Visitor = { remote_ip: '203.0.113.7', name: null, since: SINCE, control: true, paused: false };
const past = (over: Partial<PastConnection>): PastConnection => ({ at: 1_700_000_000, remote_ip: '198.51.100.7', name: null, outcome: 'connected', control: true, seconds: 480, ...over });

let root: Root;
let host: HTMLDivElement;
let history: PastConnection[] = [];
let current: Visitor | null = null;
const render = (node: ReactNode) => act(async () => { root.render(node); });
const tell = (name: string, payload: unknown) => act(async () => { on.get(name)!({ payload }); });
const press = (label: string) => act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === label)!.click(); });
const rows = () => [...host.querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent));

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  app.status = STATUS;
  app.settings = DEFAULT_SETTINGS;
  history = [];
  current = null;
  invoke.mockImplementation(async (cmd: string) => (cmd === 'connection_history' ? history : cmd === 'get_visitor' ? current : cmd === 'get_settings' ? { language: 'en' } : undefined));
});
afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  invoke.mockReset();
  on.clear();
  await i18n.changeLanguage('en');
});

describe('who can use this PC', () => {
  it('lists the live one first, once, and says why others did not get in', async () => {
    history = [
      past({ at: SINCE, remote_ip: VISITOR.remote_ip, seconds: null }),
      past({ name: 'Maria Ionescu', control: false }),
      past({ outcome: 'declined', seconds: null, control: false }),
      past({ outcome: 'unanswered', seconds: null }),
      past({ outcome: 'access_off', seconds: null }),
      past({ seconds: null }),
    ];
    await render(<HostAccessPage visitor={VISITOR} onSetUp={() => {}} />);
    expect(rows().map(r => r.slice(1))).toEqual([
      ['203.0.113.7', 'Full control', '26 min'],
      ['Maria Ionescu198.51.100.7', 'Only watch', '8 min'],
      ['198.51.100.7', 'You declined', '–'],
      ['198.51.100.7', 'Nobody answered', '–'],
      ['198.51.100.7', 'Access was off', '–'],
      ['198.51.100.7', 'Full control', '–'],
    ]);
    expect(rows()[0][0]).toBe('Now');
    await render(<HostAccessPage visitor={{ ...VISITOR, paused: true }} onSetUp={() => {}} />);
    expect(rows()[0][2]).toBe('Only watch');
  });

  it('says so when nobody connected yet, and whether connecting asks', async () => {
    await render(<HostAccessPage visitor={null} onSetUp={() => {}} />);
    expect(host.textContent).toContain('Nobody has connected yet.');
    expect(host.textContent).toContain('You approve every connection.');
    app.settings = { ...DEFAULT_SETTINGS, show_approval_dialog: false };
    await render(<HostAccessPage visitor={null} onSetUp={() => {}} />);
    expect(host.textContent).toContain('without asking');
  });

  it('offers no settings the service would not read, but still says who connected', async () => {
    app.status = { ...STATUS, managed_by_service: 'running' };
    history = [past({})];
    await render(<HostAccessPage visitor={null} onSetUp={() => {}} />);
    expect(host.querySelector('button')).toBeNull();
    expect(rows()).toHaveLength(1);
  });
});

describe('the bar while someone is connected', () => {
  it('says what they can do, takes control back and gives it again', async () => {
    current = VISITOR;
    await render(<HostBar />);
    expect(host.textContent).toContain('Someone sees and controls this PC');
    await press('Take control back');
    expect(invoke).toHaveBeenCalledWith('set_visitor_paused', { paused: true });
    await tell('visitor', { ...VISITOR, name: 'Maria', paused: true });
    expect(host.textContent).toContain('Maria sees this PC');
    await press('Give control');
    expect(invoke).toHaveBeenCalledWith('set_visitor_paused', { paused: false });
  });

  it('offers no control to give when the settings allow none, and follows the language', async () => {
    current = { ...VISITOR, control: false };
    await render(<HostBar />);
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Disconnect', '']);
    await tell('settings-changed', { language: 'ro' });
    expect(host.textContent).toContain('Cineva vede acest PC');
  });

  it('folds into a strip that still says who is here, and opens again', async () => {
    current = VISITOR;
    await render(<HostBar />);
    const named = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
    await act(async () => { named('Make this bar small').click(); });
    expect(invoke).toHaveBeenCalledWith('fold_host_bar', { folded: true });
    expect(host.textContent).toBe('');
    await tell('visitor', { ...VISITOR, name: 'Maria' });
    await act(async () => { named('Maria sees and controls this PC. Show the bar').click(); });
    expect(invoke).toHaveBeenCalledWith('fold_host_bar', { folded: false });
    expect(host.textContent).toContain('Disconnect');
  });

  it('says so when disconnecting did not work', async () => {
    current = VISITOR;
    await render(<HostBar />);
    invoke.mockRejectedValueOnce('no service');
    await press('Disconnect');
    expect(host.textContent).toContain('That did not work');
  });
});

describe('the pointer of whoever is connected', () => {
  it('carries their name, or that it is someone', async () => {
    current = { ...VISITOR, name: 'Maria Ionescu' };
    await render(<VisitorPointer />);
    expect(host.textContent).toBe('Maria Ionescu');
    await tell('visitor', VISITOR);
    expect(host.textContent).toBe('Someone');
    await tell('visitor', null);
    expect(host.innerHTML).toBe('');
  });
});

describe('the tray menu', () => {
  const t = i18n.t.bind(i18n) as (k: string, o?: Record<string, unknown>) => string;
  const ids = (over: object) => trayItems({ status: STATUS, settings: DEFAULT_SETTINGS, visitor: null, recent: [], ...over }, t).map(i => i.id);

  it('offers only what can be done', () => {
    expect(ids({})).toEqual(['id', 'copy', 'access', 'line-1', 'show', 'settings', 'quit']);
    // The service takes no settings and no password from this app.
    expect(ids({ status: { ...STATUS, managed_by_service: 'running', password: null } })).not.toContain('access');
    expect(ids({ status: { ...STATUS, running: false } })).toEqual(['show', 'settings', 'quit']);
    expect(ids({ visitor: { ...VISITOR, control: false } }).slice(0, 2)).toEqual(['visitor', 'end']);
    expect(ids({ visitor: { ...VISITOR, paused: true } })).toContain('give');
  });

  it('leaves the product name to Rust', () => {
    expect(trayItems({ status: STATUS, settings: DEFAULT_SETTINGS, visitor: null, recent: [] }, t).find(i => i.id === 'show')?.label).toBe('Open {name}');
  });
});

describe('times', () => {
  const t = i18n.t.bind(i18n) as (k: string, o?: Record<string, unknown>) => string;
  it('reads like a person would say it', () => {
    expect([0, 59, 60, 3599, 3660, -5].map(s => formatDuration(s, t))).toEqual(['under a minute', 'under a minute', '1 min', '59 min', '1 h 1 min', 'under a minute']);
    const now = new Date(2026, 11, 13, 0, 30);
    const at = (...d: [number, number, number, number, number]) => new Date(...d).getTime() / 1000;
    expect(formatWhen(at(2026, 11, 13, 0, 10), 'ro', now)).toBe('Azi, 00:10');
    expect(formatWhen(at(2026, 11, 12, 23, 50), 'ro', now)).toBe('Ieri, 23:50');
    expect(formatWhen(at(2026, 11, 3, 9, 14), 'ro', now)).toBe('3 dec., 09:14');
    expect(formatWhen(at(2025, 0, 3, 9, 14), 'ro', now)).toContain('2025');
  });
});
