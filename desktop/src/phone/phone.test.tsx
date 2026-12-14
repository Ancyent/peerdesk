// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../i18n';
import { sendsTo, sentTo, server } from './testServer';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../lib/platform', () => ({ isAndroid: true, canHost: false, isMac: false, systemName: () => 'Android' }));
const invoke = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.6.19' }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {}, emitTo: vi.fn(async () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ minimize: vi.fn(), toggleMaximize: vi.fn(), close: vi.fn(), isMaximized: async () => false, onResized: async () => () => {} }),
}));

const opened = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: opened }));

const link = vi.hoisted(() => ({ event: (() => {}) as (e: 'up' | 'lost') => void, sendInput: vi.fn() }));
vi.mock('../../../shared/viewer/usePeerLink', () => ({
  usePeerLink: (o: { onLink: typeof link.event }) => {
    link.event = o.onLink;
    return {
      startOffer: async () => {}, stream: null, audioStream: null, cursor: null, handleAnswer: vi.fn(), handleIceCandidate: vi.fn(),
      sendInput: link.sendInput, sendClipboard: (m: string[]) => { clip.sent.push(...m); return true; }, setQuality: vi.fn(), getPc: () => null, close: vi.fn(), disconnect: vi.fn(),
      getFtChannel: () => null, getTerminalChannel: () => null,
    };
  },
}));
const clip = vi.hoisted(() => ({ text: '', sent: [] as string[] }));
vi.mock('../lib/desktopClipboard', () => ({
  desktopClipboard: { readText: async () => clip.text, writeText: async () => {}, readAccess: async () => 'granted' },
}));
const signaling = vi.hoisted(() => ({ onMessage: (() => {}) as (m: unknown) => unknown, sent: [] as Array<Record<string, unknown>> }));
vi.mock('../../../shared/viewer/useSignaling', () => ({
  useSignaling: (_url: string, onMessage: (m: unknown) => void) => {
    signaling.onMessage = onMessage;
    return { send: (m: Record<string, unknown>) => { signaling.sent.push(m); }, close: () => {}, isOpen: () => true };
  },
}));

import { getTokens } from '@pd/auth';
import App from '../App';
import { setPhoneServer } from './server';

const body = () => document.body.textContent ?? '';
const all = (css: string) => [...document.querySelectorAll<HTMLElement>(css)];
const button = (name: string) => all('button').find(b => (b.getAttribute('aria-label') ?? b.textContent)?.startsWith(name) && !b.closest('[hidden], [inert]'));
const wait = (ms = 0) => act(() => new Promise<void>(r => setTimeout(r, ms)));
const until = async (what: () => unknown) => { for (let i = 0; i < 100 && !what(); i++) await wait(10); expect(what()).toBeTruthy(); };
const tap = async (name: string) => { expect(button(name), name).toBeDefined(); await act(async () => { button(name)!.click(); }); await wait(); };
const type = (field: Element | null | undefined, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
  field!.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = async () => {
  const form = all('[role="dialog"] form')[0] ?? all('form')[0];
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await wait(20);
};
const signal = (m: object) => act(async () => { await signaling.onMessage(m); });
const back = async () => { await act(async () => { history.back(); window.dispatchEvent(new PopStateEvent('popstate')); }); await wait(50); };

let root: Root;
const open = async () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(<App />); });
  await wait(50);
};
const signIn = async () => {
  type(all('input[type="email"]')[0], 'ana@example.com');
  type(all('input[type="password"]')[0], 'right');
  await submit();
  await until(() => body().includes('Reception PC'));
};
const reachSession = async () => {
  await signal({ type: 'joined' });
  await signal({ type: 'capabilities', input: true, file_transfer: true, clipboard: true });
  await act(async () => { link.event('up'); });
  await wait(50);
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('pd-touch-hint', '1');
  signaling.sent = [];
  Object.assign(clip, { text: '', sent: [] });
  link.sendInput.mockClear();
  sentTo.length = 0;
  vi.stubGlobal('fetch', vi.fn(server));
  // A finger, as the viewer asks.
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('coarse'), addEventListener() {}, removeEventListener() {} }));
  // The history the phone keeps; the tests press Back themselves.
  vi.spyOn(history, 'pushState').mockImplementation(() => {});
  vi.spyOn(history, 'back').mockImplementation(() => {});
  vi.spyOn(history, 'go').mockImplementation(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
});
afterEach(async () => {
  act(() => root.unmount());
  await wait(50);
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a phone that knows no server', () => {
  it('asks for it, keeps it once it answers, and signs in there', async () => {
    await open();
    await tap('Set the server');
    type(all('[role="dialog"] input')[0], 'desk.example');
    await submit();
    expect(body()).toContain('No PeerDesk server answers at desk.example');
    expect(localStorage.getItem('pd-server')).toBeNull();

    type(all('[role="dialog"] input')[0], 'desk.example.com/machines');
    await submit();
    expect(localStorage.getItem('pd-server')).toBe('https://desk.example.com');
    expect(body()).toContain('Server: desk.example.com');
    await signIn();
    expect(sendsTo('https://desk.example.com/api/auth/login')).toBe(1);
    expect(all('[role="dialog"]')).toEqual([]);
  });

  it('never starts or asks about a host', async () => {
    await open();
    const asked = invoke.mock.calls.map(c => (c as unknown[])[0]);
    expect(asked).not.toContain('start_agent');
    expect(asked).not.toContain('get_agent_status');
  });
});

describe('a phone', () => {
  beforeEach(async () => {
    localStorage.setItem('pd-server', 'https://desk.example.com');
    await open();
    await tap('Sign in');
    await signIn();
  });
  const connect = async () => {
    await tap('All machines');
    await tap('Reception PC');
    type(all('[role="dialog"] input[type="password"]')[0], 'k7m2pq9x');
    await submit();
    await until(() => signaling.sent.some(m => m.type === 'request_challenge'));
    await reachSession();
  };
  const sessionShown = () => all('[data-pd-phone-session]').some(e => !e.closest('[hidden]'));

  it('takes the password on the machine\'s own sheet, and connects with it', async () => {
    await connect();
    expect(sessionShown()).toBe(true);
    expect(all('[data-pd-phone-bar] button').map(b => b.textContent)).toEqual(['Keyboard', 'Picture', 'Files', 'More', 'End']);
  });

  it('Back leaves the session running, and the list leads to it again', async () => {
    await connect();
    await back();
    expect(sessionShown()).toBe(false);
    expect(body()).toContain('Open sessions');
    await tap('Reception PC');
    expect(sessionShown()).toBe(true);
    expect(signaling.sent.filter(m => m.type === 'request_challenge')).toHaveLength(1);
  });

  it('Back closes what is on top, one thing at a time', async () => {
    await connect();
    await tap('More');
    expect(all('[data-pd-phone-pop]')).toHaveLength(1);
    await back();
    expect(all('[data-pd-phone-pop]')).toHaveLength(0);
    expect(sessionShown()).toBe(true);
    await back();
    expect(sessionShown()).toBe(false);
  });

  it('Back gives up a connection that has not come up', async () => {
    type(all('[data-pd-find] input')[0], '123456789');
    await submit();
    await wait(50);
    expect(body()).toContain('Connect to 123 456 789');
    await back();
    expect(body()).not.toContain('Connect to 123 456 789');
    expect(body()).not.toContain('Open sessions');
  });

  it('the extra keys go with the next letter, and nothing stays held', async () => {
    await connect();
    await tap('Keyboard');
    const field = all('textarea')[0] as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    await tap('Ctrl');
    expect(button('Ctrl')!.getAttribute('aria-pressed')).toBe('true');
    link.sendInput.mockClear();
    type(field, `${field.value}c`);
    type(field, `${field.value}d`);
    expect(link.sendInput.mock.calls.map(([e]) => `${e.type} ${e.code || e.key}`)).toEqual([
      'key_down ControlLeft', 'key_down KeyC', 'key_up KeyC', 'key_up ControlLeft', 'key_down d', 'key_up d',
    ]);
    expect(button('Ctrl')!.getAttribute('aria-pressed')).toBe('false');

    link.sendInput.mockClear();
    await tap('Win');
    await tap('Win');
    expect(link.sendInput.mock.calls.map(([e]) => `${e.type} ${e.code}`)).toEqual(['key_down MetaLeft', 'key_up MetaLeft']);

    await tap('Alt');
    act(() => field.blur());
    expect(all('[data-pd-phone-keys]')).toHaveLength(0);
    await tap('Keyboard');
    expect(button('Alt')!.getAttribute('aria-pressed'), 'the keyboard went away with it').toBe('false');
  });

  it('only watching puts the keyboard away', async () => {
    await connect();
    await tap('Keyboard');
    await tap('More');
    await tap('Only watch');
    expect(button('Keyboard')).toBeUndefined();
    expect(all('[data-pd-phone-keys]')).toHaveLength(0);
  });

  it('a press on the bar leaves the keyboard open, so nothing moves before the tap is over', async () => {
    await connect();
    await tap('Keyboard');
    for (const name of ['Keyboard', 'More', 'End']) {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      button(name)!.dispatchEvent(down);
      expect(down.defaultPrevented, name).toBe(true);
    }
    await tap('Picture');
    await tap('Keyboard');
    expect(all('[data-pd-phone-pop]'), 'not over the bar').toHaveLength(0);
  });

  it('sends nothing copied here to a session behind the list', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    await connect();
    clip.text = 'for the session';
    await wait(1100);
    expect(clip.sent.join()).toContain('for the session');
    await back();
    clip.sent = [];
    clip.text = 'not for it';
    await wait(1100);
    expect(clip.sent).toEqual([]);
    await tap('Reception PC');
    await wait(50);
    expect(clip.sent.join(), 'back in front').toContain('not for it');
  });

  it('leaves what was open in a session with it', async () => {
    await connect();
    await tap('More');
    await tap('Clipboard');
    expect(all('[data-testid="clipboard-panel"]')).toHaveLength(1);
    await tap('Back to your machines');
    expect(sessionShown()).toBe(false);
    expect(all('[data-testid="clipboard-panel"]')).toHaveLength(0);
  });

  it('keeps nothing of a sign-in the old server answers after the change', async () => {
    let answer: () => void = () => {};
    const slow = new Promise<void>(r => { answer = r; });
    await tap('Settings');
    await tap('Sign out');
    await tap('Sign in');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/auth/login')) await slow;
      return server(input);
    }));
    type(all('input[type="email"]')[0], 'ana@example.com');
    type(all('input[type="password"]')[0], 'right');
    await submit();
    await back();
    act(() => setPhoneServer('https://other.example'));
    await act(async () => { answer(); });
    await wait(50);
    expect(getTokens()).toBeNull();
    expect(body()).not.toContain('ana@example.com');
  });

  it('has all its settings on one page, with the way back to the list', async () => {
    await tap('Settings');
    for (const text of ['desk.example.com', 'Balanced', 'Share the clipboard', 'Rom\u00e2n\u0103', 'Version 0.7.0 is ready', 'Session buttons when held sideways']) expect(body()).toContain(text);
    expect(body()).not.toContain('API key');
    await tap('Update');
    expect(opened).toHaveBeenCalledWith('https://desk.example.com/api/releases/download/peerdesk-android-0.7.0.apk');
    await back();
    expect(all('[data-pd-settings]')).toEqual([]);
  });
});
