// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Read once, by lib/platform.ts and @pd/viewer, when they load.
vi.hoisted(() => Object.defineProperty(navigator, 'userAgent', {
  value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)', configurable: true,
}));
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.6.19' }));
const heard = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => { heard.set(name, cb); return () => {}; }),
  emit: vi.fn(), emitTo: vi.fn(async () => {}),
}));
const win = vi.hoisted(() => ({ full: false, resized: new Set<() => void>() }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async () => () => {}, isFullscreen: async () => win.full, isMaximized: async () => false,
    onResized: async (cb: () => void) => { win.resized.add(cb); return () => win.resized.delete(cb); },
  }),
}));

import i18n from './i18n';
import App from './App';
import { HostBar } from './host/HostBar';

let root: Root;
let host: HTMLDivElement;
let allowed: Record<string, boolean> = { screen: false, control: false, reopen: false };
let settings: Record<string, unknown> = {};

const start = async () => {
  host = document.body.appendChild(document.createElement('div'));
  await act(async () => { root = createRoot(host); root.render(<App />); });
};
const stop = () => { act(() => root.unmount()); host.remove(); };
const text = () => document.body.textContent ?? '';
const named = (name: string) => [...document.body.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!;
const press = (name: string) => act(async () => { named(name).click(); });
const saved = () => invoke.mock.calls.filter(c => c[0] === 'save_settings').map(c => c[1].settings.access_mode);
const last = (cmd: string) => invoke.mock.calls.filter(c => c[0] === cmd).slice(-1)[0]?.[1];
const FIRST = 'What will you use PeerDesk for?';

beforeEach(async () => {
  await i18n.changeLanguage('en');
  localStorage.clear();
  allowed = { screen: false, control: false, reopen: false };
  settings = { access_mode: 'full' };
  win.full = false;
  invoke.mockReset();
  heard.clear();
  invoke.mockImplementation(async (cmd: string, args?: { what?: string }) => cmd === 'mac_allow' ? void (allowed[`${args?.what}_asked`] = true)
    : cmd === 'mac_permissions' ? { ...allowed }
    : cmd === 'get_settings' ? settings : cmd === 'get_visitor' ? null : cmd === 'connection_history' ? []
      : cmd === 'start_agent' || cmd === 'get_agent_status'
        ? { running: true, peer_id: '123456789', approval_status: 'approved', server_url: 'http://server.example', access_mode: 'full', password: 'pw' } : {});
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
});
afterEach(() => { stop(); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the first time on a Mac', () => {
  it('asks what it is for, shows what macOS has to allow, and asks no more', async () => {
    await start();
    await vi.waitFor(() => expect(text()).toContain('Accessibility'));
    expect(text()).toContain(FIRST);
    expect(text()).toContain('You can allow the rest later.');
    await press('Allow Accessibility');
    expect(last('mac_allow')).toEqual({ what: 'control' });
    await vi.waitFor(() => expect(named('Open System Settings for Accessibility')).toBeDefined());
    await press('Continue');
    expect(text()).not.toContain(FIRST);
    expect(saved()).toEqual([]);
    stop();
    await start();
    await vi.waitFor(() => expect(text()).toContain('123 456 789'));
    expect(text()).not.toContain(FIRST);
  });

  it('lets nobody in when it is only for connecting to others', async () => {
    await start();
    await vi.waitFor(() => expect(text()).toContain(FIRST));
    await act(async () => { [...document.querySelectorAll<HTMLElement>('[data-pd-uses] button')][0].click(); });
    expect(text()).toContain('Nothing to set up.');
    expect(named('Allow Accessibility')).toBeUndefined();
    await press('Continue');
    await vi.waitFor(() => expect(saved()).toEqual(['no_incoming']));
  });
});

describe('the window on a Mac', () => {
  beforeEach(() => localStorage.setItem('pd-first-screen', '1'));

  it('leaves the buttons to macOS and speaks of a Mac', async () => {
    await start();
    await vi.waitFor(() => expect(text()).toContain('123 456 789'));
    for (const name of ['Minimize', 'Maximize', 'Close']) expect(named(name)).toBeUndefined();
    expect(text()).toContain('This Mac');
    expect(text()).not.toContain('This PC');
    expect(document.querySelector('aside [data-tauri-drag-region]')).not.toBeNull();
  });

  it('says in the menus what they do, in the language of the app', async () => {
    await start();
    expect(last('set_app_menu').words).toMatchObject({ quit: 'Quit {name}', settings: 'Settings…', close: 'Close Window' });
    const keys = (last('set_tray_menu').items as Array<{ id: string; shortcut?: string }>).filter(i => i.shortcut).map(i => i.shortcut);
    expect(keys).toEqual(['Cmd+O', 'Cmd+,', 'Cmd+Q']);
    await act(async () => { await i18n.changeLanguage('ro'); });
    expect(last('set_app_menu').words).toMatchObject({ settings: 'Set\u0103ri…', edit: 'Editare' });
  });

  it('says what others cannot do yet, until macOS allows it', async () => {
    allowed = { screen: true, control: false, reopen: false };
    await start();
    await vi.waitFor(() => expect(named('They can only watch for now')).toBeDefined());
    await press('They can only watch for now');
    expect(text()).toContain('Needs Accessibility, below.');
    expect(text()).toContain('Allowed');
    vi.useFakeTimers();
    stop();
    allowed = { screen: false, control: false, reopen: false };
    await start();
    await vi.waitFor(() => expect(named('They cannot see this Mac yet')).toBeDefined());
    allowed = { screen: true, control: true, reopen: false };
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(named('They cannot see this Mac yet')).toBeUndefined();
  });

  it('asks to be opened again once the mouse and keyboard are allowed', async () => {
    allowed = { screen: true, control: false, reopen: true };
    await start();
    await vi.waitFor(() => expect(named('They can only watch until you open PeerDesk again')).toBeDefined());
    await press('They can only watch until you open PeerDesk again');
    await press('Open again');
    expect(invoke.mock.calls.some(c => c[0] === 'reopen_app')).toBe(true);
  });

  it('says what to do when the screen is on in the list and still does not count', async () => {
    await start();
    await vi.waitFor(() => expect(named('They cannot see this Mac yet')).toBeDefined());
    await press('They cannot see this Mac yet');
    expect(named('Open again')).toBeUndefined();
    await press('Allow Screen Recording');
    expect(last('mac_allow')).toEqual({ what: 'screen' });
    await vi.waitFor(() => expect(text()).toContain('Open PeerDesk again so it counts.'));
    expect(named('Open System Settings for Screen Recording')).toBeDefined();
    await press('Open again');
    expect(invoke.mock.calls.some(c => c[0] === 'reopen_app')).toBe(true);
  });

  it('promises nothing to fix where others may not control it anyway', async () => {
    settings = { access_mode: 'view_only' };
    allowed = { screen: true, control: false, reopen: false };
    await start();
    await vi.waitFor(() => expect(text()).toContain('123 456 789'));
    expect(named('They can only watch for now')).toBeUndefined();
  });

  it('gives back the room of its buttons in full screen', async () => {
    await start();
    await press('Settings');
    const pad = () => document.querySelector<HTMLElement>('[data-pd-settings-top] > div')!.style.paddingLeft;
    expect(pad()).toBe('74px');
    win.full = true;
    await act(async () => { win.resized.forEach(cb => cb()); });
    expect(pad()).toBe('');
  });
});

describe('what macOS has not allowed yet', () => {
  beforeEach(() => localStorage.setItem('pd-first-screen', '1'));
  const ALERT = 'macOS does not let others use this Mac yet';

  it('is said when the app opens, until Later', async () => {
    await start();
    await vi.waitFor(() => expect(text()).toContain(ALERT));
    await press('Later');
    expect(text()).not.toContain(ALERT);
  });

  it('is not said when macOS allows what the settings need', async () => {
    allowed = { screen: true, control: false, reopen: false };
    settings = { access_mode: 'view_only' };
    await start();
    await vi.waitFor(() => expect(text()).toContain('123 456 789'));
    expect(text()).not.toContain(ALERT);
  });

  it('is not said when nobody may connect', async () => {
    settings = { access_mode: 'no_incoming' };
    await start();
    await vi.waitFor(() => expect(text()).toContain('123 456 789'));
    expect(text()).not.toContain(ALERT);
  });

  it('says who was turned down, after Later as well', async () => {
    await start();
    await vi.waitFor(() => expect(text()).toContain(ALERT));
    await press('Later');
    await act(async () => { heard.get('mac-held-back')!({ payload: { name: 'Maria', remote_ip: '203.0.113.7', refused: true } }); });
    expect(text()).toContain('Maria tried to connect');
    expect(text()).toContain('The connection was turned down');
  });

  it('goes once macOS allows it', async () => {
    vi.useFakeTimers();
    await start();
    await vi.waitFor(() => expect(text()).toContain(ALERT));
    allowed = { screen: true, control: true, reopen: false };
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(text()).not.toContain(ALERT);
  });
});

describe('the Mac window file', () => {
  const files = import.meta.glob('../src-tauri/tauri*.json', { eager: true, import: 'default' }) as Record<string, { app: { windows: Array<Record<string, unknown>> } }>;
  const read = (name: string) => files[`../src-tauri/${name}`].app.windows;

  it('replaces the list of windows, so it repeats the rest of the main one', () => {
    const { decorations: _, ...main } = read('tauri.conf.json')[0];
    expect(read('tauri.macos.conf.json')).toEqual([{ ...main, decorations: true, titleBarStyle: 'Overlay', hiddenTitle: true, trafficLightPosition: { x: 18, y: 24 }, backgroundThrottling: 'disabled' }]);
  });
});

describe('the bar while macOS holds back the mouse and keyboard', () => {
  const visitor = { remote_ip: '203.0.113.7', name: 'Maria', since: 1_700_000_000, control: false, paused: false };
  const bar = async () => {
    const before = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd: string) => (cmd === 'get_visitor' ? visitor : before(cmd)));
    host = document.body.appendChild(document.createElement('div'));
    await act(async () => { root = createRoot(host); root.render(<HostBar />); });
  };

  it('says why they can only watch, and opens the place to allow it', async () => {
    allowed = { screen: true, control: false, reopen: false };
    await bar();
    expect(text()).toContain('Maria can only watch');
    await press('Allow control');
    expect(last('mac_allow')).toEqual({ what: 'control' });
  });

  it('asks to be opened again once it is allowed', async () => {
    allowed = { screen: true, control: false, reopen: true };
    await bar();
    await press('Open again');
    expect(invoke).toHaveBeenCalledWith('reopen_app');
  });

  it('leaves macOS out of it when the settings allow only watching', async () => {
    settings = { access_mode: 'view_only' };
    await bar();
    expect(text()).toContain('Maria sees this Mac');
    expect(named('Allow control')).toBeUndefined();
  });
});
