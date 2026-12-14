// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.hoisted(() => Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15', configurable: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));
const win = vi.hoisted(() => ({ full: false, resized: new Set<() => void>() }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    isFullscreen: async () => win.full,
    onResized: async (cb: () => void) => { win.resized.add(cb); return () => win.resized.delete(cb); },
  }),
}));
const wire = vi.hoisted(() => ({ input: vi.fn(), say: (() => {}) as (m: unknown) => void, link: (() => {}) as (e: 'up' | 'lost') => void, stream: null as MediaStream | null }));
vi.mock('../../../shared/viewer/usePeerLink', () => ({
  usePeerLink: (o: { onLink: (e: 'up' | 'lost') => void }) => {
    wire.link = o.onLink;
    const none = () => {};
    return {
      startOffer: async () => {}, stream: wire.stream, audioStream: null, cursor: null, handleAnswer: none, handleIceCandidate: none,
      sendInput: wire.input, sendClipboard: () => true, setQuality: none, getPc: () => null, close: none, disconnect: none,
      getFtChannel: () => null, getTerminalChannel: () => null,
    };
  },
}));
vi.mock('../../../shared/viewer/useSignaling', () => ({
  useSignaling: (_url: string, say: (m: unknown) => void) => { wire.say = say; return { send: () => {}, close: () => {}, isOpen: () => true }; },
}));
vi.mock('../machines/MachinesContext', () => ({ useMachineList: () => ({ machines: [], savedPassword: vi.fn(), savePassword: vi.fn(), forgetPassword: vi.fn(), iceServers: vi.fn() }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: null, accessToken: null, ensureFreshToken: async () => null, connectTicket: async () => undefined }) }));

import { NotifyProvider } from '@pd/ui';
import '../i18n';
import { ViewerTab } from './ViewerTab';

let root: Root;
let host: HTMLDivElement;
const coverScreen = vi.fn(async (on: boolean) => { win.full = on; });
const resize = () => act(async () => { win.resized.forEach(cb => cb()); });
const button = (name: string) => [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!;

async function reachSession(os: string) {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(
    <NotifyProvider>
      <ViewerTab session={{ id: '123456789', state: 'connecting' }} signalingUrl="ws://example.invalid" onStateChange={() => {}} onClose={() => {}} onOtherAccount={() => {}} toolbarPosition="top" coverScreen={coverScreen} windowControls={<i />} />
    </NotifyProvider>); });
  const input = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'pw');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await act(async () => { wire.say({ type: 'joined' }); });
  wire.stream = new MediaStream();
  await act(async () => { wire.say({ type: 'capabilities', input: true, file_transfer: true, terminal: true, os }); });
  await act(async () => { wire.link('up'); });
  return host.querySelector('video')!;
}

beforeEach(() => { win.full = false; wire.input.mockClear(); coverScreen.mockClear(); });
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; wire.stream = null; });

describe('a session on a Mac', () => {
  it('takes Command as Ctrl on a PC, until it is switched off', async () => {
    const video = await reachSession('windows');
    const command = (type: string) => act(() => { video.dispatchEvent(new KeyboardEvent(type, { key: 'Meta', code: 'MetaLeft', metaKey: type === 'keydown', bubbles: true })); });
    command('keydown');
    expect(wire.input).toHaveBeenLastCalledWith({ type: 'key_down', key: 'Control', code: 'ControlLeft' });
    command('keyup');
    await act(async () => { button('Keys').click(); });
    await act(async () => { button('Use ⌘ as Ctrl').click(); });
    command('keydown');
    expect(wire.input).toHaveBeenLastCalledWith({ type: 'key_down', key: 'Meta', code: 'MetaLeft' });
  });

  it('offers the shortcuts of a Mac for one', async () => {
    await reachSession('macos');
    await act(async () => { button('Keys').click(); });
    await act(async () => { button('Send ⌘ + Space').click(); });
    expect(wire.input.mock.calls.map(c => c[0].code)).toEqual(['ControlLeft', 'Space', 'Space', 'ControlLeft']);
  });

  it('covers the screen with the window, and comes back with the green button too', async () => {
    await reachSession('windows');
    const room = () => host.querySelector<HTMLElement>('[data-pd-bar]')?.style.paddingLeft;
    expect(room()).toBe('86px');
    await act(async () => { button('Full screen').click(); });
    expect(coverScreen).toHaveBeenLastCalledWith(true);
    await resize();
    expect(document.querySelector('[data-testid="fullscreen-pill"]')).not.toBeNull();
    win.full = false;
    await resize();
    expect(document.querySelector('[data-testid="fullscreen-pill"]')).toBeNull();
    expect(room()).toBe('86px');
  });
});
