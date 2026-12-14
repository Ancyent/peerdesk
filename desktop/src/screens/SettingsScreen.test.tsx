// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import i18n from '../i18n';
import { SettingsScreen, type SettingsPage } from './SettingsScreen';
import { DEFAULT_SETTINGS, type AgentStatus, type AppSettings } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
const ctx = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, status: {} as unknown, updateSetting: (() => {}) as unknown, refresh: vi.fn(), start: vi.fn() }));
vi.mock('../context/AppContext', () => ({
  useSettingsContext: () => ({ settings: ctx.settings, loaded: true, updateSetting: ctx.updateSetting }),
  useAgentContext: () => ({ status: ctx.status, refresh: ctx.refresh, start: ctx.start }),
}));
const auth = vi.hoisted(() => ({ user: null as unknown, signOut: vi.fn() }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));
const update = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('../update/UpdateManager', () => ({ useUpdate: () => update.current }));

const STATUS: AgentStatus = {
  running: true, peer_id: '123456789', approval_status: 'approved', server_url: 'https://pd.example.test',
  access_mode: 'full', password: 'abc123', password_set: true, own_password: false, both_passwords: false, managed_by_service: null,
};
const OWN = { password: null, own_password: true } as const;

let root: Root | null = null;
const onBack = vi.fn();
const onSignIn = vi.fn();
const settings = () => ctx.settings as unknown as AppSettings;

function Harness({ start, page }: { start: Partial<AppSettings>; page: SettingsPage }) {
  const [s, setS] = useState<AppSettings>({ ...DEFAULT_SETTINGS, ...start });
  ctx.settings = s as unknown as Record<string, unknown>;
  ctx.updateSetting = (k: string, v: unknown) => setS(prev => ({ ...prev, [k]: v }));
  return <SettingsScreen initialPage={page} onBack={onBack} onSignIn={onSignIn} />;
}

const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

async function open(page: SettingsPage, start: Partial<AppSettings> = {}, status: Partial<AgentStatus> = {}) {
  ctx.status = { ...STATUS, ...status };
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => { root!.render(<NotifyProvider><ConfirmProvider><Harness start={start} page={page} /></ConfirmProvider></NotifyProvider>); });
  await flush();
}

beforeEach(() => {
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'get_agent_log' ? [] : undefined));
  update.current = { current: '0.6.19', latest: null, status: 'idle', available: false, checked: false, isAndroid: false, check: vi.fn(), openDownloadPage: vi.fn() };
  auth.user = null;
});
afterEach(() => {
  act(() => { root?.unmount(); });
  root = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
  invokeMock.mockReset();
  vi.useRealTimers();
});

const text = () => document.body.textContent ?? '';
const buttons = () => [...document.querySelectorAll('button')];
const button = (name: string) => buttons().find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!;
const toggle = (name: string) => document.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`)!;
const on = (name: string) => toggle(name).getAttribute('aria-checked') === 'true';
const click = async (el: HTMLElement) => { act(() => { el.click(); }); await flush(); };
const field = (label: string) => {
  const l = [...document.querySelectorAll('label')].find(x => x.textContent?.startsWith(label))!;
  return (l.htmlFor ? document.getElementById(l.htmlFor) : l.querySelector('input')) as HTMLInputElement;
};
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const choice = (group: string) => [...document.querySelectorAll(`[role="group"][aria-label="${group}"] button`)] as HTMLButtonElement[];
const picked = (group: string) => choice(group).filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent);
const pick = (group: string, name: string) => click(choice(group).find(b => b.textContent === name)!);

describe('the settings pages', () => {
  it('are five, named, with the open one marked', async () => {
    await open('access');
    const tabs = [...document.querySelectorAll('nav button')];
    expect(tabs.map(b => b.textContent)).toEqual(['General', 'Access', 'Sessions', 'Account', 'Advanced']);
    expect(tabs.filter(b => b.hasAttribute('aria-current')).map(b => b.textContent)).toEqual(['Access']);
    await click(tabs[2] as HTMLElement);
    expect(text()).toContain('Open sessions in full screen');
    expect(tabs[2].getAttribute('aria-current')).toBe('page');
  });

  it('go back from the button and with Esc, but not with the Esc of a dialog over them', async () => {
    await open('access');
    const esc = (el: Element) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await click(button('Back'));
    expect(onBack).toHaveBeenCalledTimes(1);
    await click(button('Set password…'));
    esc(document.querySelector('[role="dialog"] input')!);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    esc(toggle('Lock this PC when a session ends'));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it.each(['general', 'access', 'sessions', 'account', 'advanced'] as const)('%s has every text in both languages', async (page) => {
    for (const lng of ['en', 'ro']) {
      await act(async () => { await i18n.changeLanguage(lng); });
      await open(page, { access_mode: 'view_only' }, OWN);
      expect(text()).not.toMatch(/\b(settings|common|viewer|home):/);
      expect(text()).not.toMatch(/\{\{/);
      act(() => { root?.unmount(); });
      document.body.innerHTML = '';
    }
    await act(async () => { await i18n.changeLanguage('en'); });
    root = null;
  });
});

describe('General', () => {
  it('saves what it shows', async () => {
    await open('general');
    await click(toggle('Open PeerDesk when you log in'));
    await click(toggle('Keep running in the tray'));
    await click(toggle('Look for new versions by itself'));
    expect(settings()).toMatchObject({ start_on_boot: true, minimize_to_tray: false, auto_update: false });
    await pick('Appearance', 'Dark');
    expect(picked('Appearance')).toEqual(['Dark']);
  });

  it('calls a version the newest only after the server said so', async () => {
    await open('general');
    expect(text()).toContain('Version 0.6.19');
    expect(text()).not.toContain('the newest one');
    await click(button('Check now'));
    expect(update.current.check).toHaveBeenCalledWith(true);
  });
});

describe('Access', () => {
  const ROWS = ['Mouse and keyboard', 'Shared clipboard', 'Files', 'Sound from this PC'];

  it('has a switch for each password on every row, and sound off in both', async () => {
    await open('access');
    for (const r of ROWS) for (const p of ['Temporary password', 'Your own password']) expect(toggle(`${r}: ${p}`), r).not.toBeNull();
    expect(on('Sound from this PC: Temporary password')).toBe(false);
    expect(on('Files: Temporary password')).toBe(false);
    expect(on('Files: Your own password')).toBe(true);
  });

  it('changes one password without touching the other', async () => {
    await open('access');
    await click(toggle('Shared clipboard: Temporary password'));
    expect(settings().attended_permissions).toEqual({ ...DEFAULT_SETTINGS.attended_permissions, allow_clipboard: false });
    expect(settings().allow_clipboard).toBe(true);
    await click(toggle('Files: Your own password'));
    expect(settings().allow_file_transfer).toBe(false);
    expect(settings().attended_permissions.allow_file_transfer).toBe(false);
  });

  it('says which password is in use, and who is asked', async () => {
    await open('access', { ask_with_own_password: false }, OWN);
    const head = (p: string) => document.querySelector(`th[data-profile="${p}"]`)!.textContent;
    expect(head('attended')).toBe('Temporary passwordYou approve each time');
    expect(head('unattended')).toBe('Your own passwordNobody needs to be hereIn use now');
  });

  it('does not promise more than the access level allows', async () => {
    await open('access', { access_mode: 'view_only' });
    expect(text()).toContain('nobody can use the mouse and keyboard');
  });

  it('locks and disconnects when asked to, and keeps an unusual time from the file', async () => {
    await open('access');
    await click(toggle('Lock this PC when a session ends'));
    await click(toggle('Disconnect someone who does nothing'));
    expect(settings()).toMatchObject({ lock_screen_after_session: true, auto_disconnect_minutes: 30 });
    await click(toggle('Disconnect someone who does nothing'));
    expect(settings().auto_disconnect_minutes).toBeNull();
    act(() => { root!.unmount(); });
    await open('access', { auto_disconnect_minutes: 45 });
    expect(document.querySelector('select')!.value).toBe('45');
  });

  it('offers nothing the service would ignore', async () => {
    invokeMock.mockImplementation(async (cmd: string) => (cmd === 'service_password_command' ? 'agent --set-password' : []));
    await open('access', {}, { managed_by_service: 'running', password: null });
    expect(document.querySelector('[role="switch"]')).toBeNull();
    await click(button('How to change it…'));
    expect(document.querySelector('[data-testid="service-password-command"]')!.textContent).toBe('agent --set-password');
    expect(document.querySelector('input')).toBeNull();
  });
});

describe('Your own password', () => {
  const start = async (status = {}, s: Partial<AppSettings> = {}) => {
    await open('access', s, status);
    await click(button('password' in status ? 'Change…' : 'Set password…'));
  };
  const submit = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].pop()!;

  it('says what is missing while typing', async () => {
    await start();
    expect(submit().disabled).toBe(true);
    type(field('New password'), 'abcdefg');
    expect(text()).toContain('1 to go');
    type(field('New password'), 'abcdefgh');
    expect(text()).toContain('Now type it again.');
    type(field('Type it again'), 'abc');
    expect(text()).not.toContain('not the same');
    type(field('Type it again'), 'abd');
    expect(text()).toContain('The two are not the same.');
    expect(submit().disabled).toBe(true);
    type(field('Type it again'), 'abcdefgh');
    expect(text()).toContain('Both are the same.');
    expect(submit().disabled).toBe(false);
  });

  it('is saved, lets in without asking, and refreshes what is shown', async () => {
    await start();
    type(field('New password'), 'my own pw');
    type(field('Type it again'), 'my own pw');
    await click(submit());
    expect(invokeMock).toHaveBeenCalledWith('set_password', { password: 'my own pw', ask: false });
    expect(settings().ask_with_own_password).toBe(false);
    expect(settings().show_approval_dialog).toBe(true);
    expect(ctx.refresh).toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps asking when that was the choice, also when only the password changes', async () => {
    await start(OWN);
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!.checked).toBe(false);
    type(field('New password'), 'my own pw');
    type(field('Type it again'), 'my own pw');
    await click(submit());
    expect(settings().ask_with_own_password).toBe(true);
  });

  it('changes nothing when the machine refuses it', async () => {
    await start();
    invokeMock.mockImplementation(async (cmd: string) => { if (cmd === 'set_password') throw 'disk full'; });
    type(field('New password'), 'my own pw');
    type(field('Type it again'), 'my own pw');
    await click(submit());
    expect(text()).toContain('The password could not be saved: disk full');
    expect(settings().ask_with_own_password).toBeUndefined();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('is in use beside the temporary one where the server takes both', async () => {
    await open('access', {}, { own_password: true, both_passwords: true });
    expect(document.querySelectorAll('[data-pd-set-now]')).toHaveLength(2);
    await click(button('Stop using it'));
    expect(text()).toContain('Only a temporary password will work.');
  });

  it('gives way to a temporary one only after a yes', async () => {
    await open('access', {}, OWN);
    await click(button('Use a temporary one'));
    expect(invokeMock).not.toHaveBeenCalledWith('reset_password', expect.anything());
    await click([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button, [role="alertdialog"] button')].find(b => b.textContent === 'Use a temporary one')!);
    expect(invokeMock).toHaveBeenCalledWith('reset_password', { keepOwn: false });
    expect(ctx.refresh).toHaveBeenCalled();
  });
});

describe('Sessions', () => {
  it('saves how sessions start', async () => {
    await open('sessions');
    expect(picked('Picture')).toEqual(['Balanced']);
    await pick('Picture', 'Sharp');
    await click(toggle('Open sessions in full screen'));
    await click(toggle('Play sound from the other machine'));
    expect(settings()).toMatchObject({ image_quality: 'best', open_sessions_full_screen: true, play_sound: false });
  });
});

describe('Account', () => {
  const unsaved = () => document.querySelector('[data-testid="network-unsaved"]');

  it('shows who is signed in and where, or offers to sign in', async () => {
    await open('account');
    await click(button('Sign in'));
    expect(onSignIn).toHaveBeenCalled();
    act(() => { root!.unmount(); });
    auth.user = { id: '1', email: 'ana@example.com', name: 'Ana' };
    await open('account');
    expect(text()).toContain('Anaana@example.com · signed in to pd.example.test');
    await click(button('Sign out'));
    expect(auth.signOut).toHaveBeenCalled();
  });

  it('says when something typed is not saved yet', async () => {
    await open('account');
    expect(field('Address').value).toBe('https://pd.example.test');
    expect(unsaved()).toBeNull();
    type(field('Address'), 'https://other.example.test');
    expect(unsaved()).not.toBeNull();
    type(field('Address'), 'https://pd.example.test');
    expect(unsaved()).toBeNull();
    type(field('API key'), 'pd_new');
    expect(unsaved()).not.toBeNull();
  });

  it('saves both and connects again', async () => {
    vi.useFakeTimers();
    await open('account');
    type(field('Address'), 'https://other.example.test');
    type(field('API key'), 'pd_new');
    await click(button('Save and reconnect'));
    expect(invokeMock).toHaveBeenCalledWith('apply_config_link', { url: 'peerdesk://setup?server=https%3A%2F%2Fother.example.test&api_key=pd_new' });
    expect(unsaved()).toBeNull();
    expect(field('API key').value).toBe('');
    act(() => { vi.advanceTimersByTime(1500); });
    expect(ctx.start).toHaveBeenCalled();
  });

  it('asks for nothing the service would not use', async () => {
    await open('account', {}, { managed_by_service: 'running', password: null, approval_status: 'standalone' });
    expect(text()).toContain('An administrator sets it.');
    expect(text()).toContain('https://pd.example.test');
    expect(document.querySelector('input')).toBeNull();
    await click([...document.querySelectorAll<HTMLElement>('nav button')].pop()!);
    expect(text()).not.toContain('On the server');
  });

  it('keeps what was typed when saving fails', async () => {
    await open('account');
    invokeMock.mockImplementation(async () => { throw 'bad link'; });
    type(field('API key'), 'pd_new');
    await click(button('Save and reconnect'));
    expect(unsaved()).not.toBeNull();
    expect(field('API key').value).toBe('pd_new');
  });

  it('takes a setup link from the clipboard, and nothing else', async () => {
    const readText = vi.fn(async () => 'hello');
    Object.defineProperty(navigator, 'clipboard', { value: { readText }, configurable: true });
    await open('account');
    await click(button('Paste setup link'));
    expect(invokeMock).not.toHaveBeenCalled();
    expect(text()).toContain('There is no setup link on the clipboard');
    readText.mockResolvedValue(' peerdesk://setup?server=https%3A%2F%2Fnew.example.test&api_key=k\n');
    await click(button('Paste setup link'));
    expect(invokeMock).toHaveBeenCalledWith('apply_config_link', { url: 'peerdesk://setup?server=https%3A%2F%2Fnew.example.test&api_key=k' });
    expect(field('Address').value).toBe('https://new.example.test');
    expect(unsaved()).toBeNull();
  });
});

describe('Advanced', () => {
  it('asks separately for each password, and changing one leaves the other as it was', async () => {
    await open('advanced');
    expect(on('Ask me first: Your own password')).toBe(true);
    await click(toggle('Ask me first: Temporary password'));
    expect(settings()).toMatchObject({ show_approval_dialog: false, ask_with_own_password: true });
    expect(on('Ask me first: Your own password')).toBe(true);
    await click(toggle('Ask me first: Your own password'));
    expect(settings().ask_with_own_password).toBe(false);
  });

  it('keeps every setting that is not on the other pages', async () => {
    await open('advanced', { view_mode: 'nonsense', toolbar_position: '', codec: 'vp9' });
    expect(picked('Video format')).toEqual(['Automatic']);
    expect(picked('Picture size')).toEqual(['Fit the window']);
    expect(picked('Session bar')).toEqual(['Top']);
    await pick('Picture size', 'Original');
    await pick('Session bar', 'Left');
    await pick('Video format', 'H.264');
    await click(toggle('Show who is connected'));
    await click(toggle("Show this PC's mouse pointer to them"));
    await click(toggle('Command line: Temporary password'));
    expect(settings()).toMatchObject({ view_mode: 'original', toolbar_position: 'left', codec: 'h264', show_host_bar: false, show_remote_cursor: false });
    expect(settings().attended_permissions.allow_terminal).toBe(true);
    expect(text()).toContain('Hardware accelerationNot available yet');
    expect(text()).toContain('123 456 789');
    expect(text()).toContain('0.6.19');
  });

  it('keeps only what this app does itself when the service shares the machine', async () => {
    await open('advanced', {}, { managed_by_service: 'running', password: null });
    expect(buttons().filter(b => b.getAttribute('role') === 'switch').map(b => b.getAttribute('aria-label'))).toEqual(['Show who is connected']);
  });

  it.each([['approved', 'ok'], ['standalone', 'ok'], ['pending', 'warn'], ['denied', 'bad']] as const)('shows %s as %s', async (approval_status, tone) => {
    await open('advanced', {}, { approval_status });
    expect(document.querySelector<HTMLElement>('[data-tone]')!.dataset.tone).toBe(tone);
  });
});
