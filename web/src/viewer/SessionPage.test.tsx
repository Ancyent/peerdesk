// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import i18n from '../i18n';
import { api, type MachineOut } from '../api/client';
import { SessionPage } from './SessionPage';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const wire = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  onMessage: (() => {}) as (m: unknown) => void,
  onLink: (() => {}) as (e: 'up' | 'lost') => void,
  sendInput: vi.fn(),
  setOwnPointer: vi.fn(),
}));
vi.mock('../../../shared/viewer/useSignaling', () => ({
  useSignaling: (_url: string, onMessage: (m: unknown) => void) => {
    wire.onMessage = onMessage;
    return { send: (m: Record<string, unknown>) => { wire.sent.push(m); }, close: () => {}, isOpen: () => true };
  },
}));
vi.mock('../../../shared/viewer/usePeerLink', () => ({
  usePeerLink: (o: { onLink: (e: 'up' | 'lost') => void }) => {
    wire.onLink = o.onLink;
    const none = () => {};
    return {
      startOffer: async () => {}, close: none, disconnect: none, handleAnswer: async () => {}, handleIceCandidate: async () => {},
      stream: null, audioStream: null, cursor: null, sendInput: wire.sendInput, sendClipboard: () => true, setQuality: none, setOwnPointer: wire.setOwnPointer,
      getPc: () => null, getFtChannel: () => null, getTerminalChannel: () => null,
    };
  },
}));
const auth = vi.hoisted(() => ({ user: { id: 'u', toolbar_position: null }, accessToken: 'tok', setSessionActive: vi.fn() }));
vi.mock('../auth/useAuth', () => ({ useAuth: () => auth }));

const MACHINE = { id: 'm1', peer_id: '987654321', name: 'Reception PC', is_online: true, last_seen_at: null, has_saved_password: false } as unknown as MachineOut;

let root: Root;
let host: HTMLDivElement;
const onClose = vi.fn();
const mount = (machine: Partial<MachineOut> | null = {}, peerId = MACHINE.peer_id) => act(async () => {
  root.render(<NotifyProvider><SessionPage peerId={peerId} machine={machine && { ...MACHINE, ...machine }} onClose={onClose} /></NotifyProvider>);
});
const named = (name: string) => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!;
const fill = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = () => act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
const say = (m: object) => act(async () => { wire.onMessage(m); });
const password = () => host.querySelector<HTMLInputElement>('input[type="password"]')!;
const joins = () => wire.sent.filter(m => m.type === 'join');

beforeEach(async () => {
  await i18n.changeLanguage('en');
  wire.sent = [];
  localStorage.clear();
  wire.setOwnPointer.mockReset(); wire.sendInput.mockReset(); onClose.mockReset(); auth.setSessionActive.mockReset();
  vi.spyOn(api.connect, 'ticket').mockResolvedValue({ ticket: 'v1.p.s' } as never);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks(); });

describe('SessionPage', () => {
  it('connects with the typed password, and saves it once accepted', async () => {
    const save = vi.spyOn(api.machines, 'saveSavedPassword').mockResolvedValue(undefined as never);
    await mount();
    expect(host.textContent).toContain('Connect to Reception PC');
    fill(password(), 'pw');
    act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submit();
    expect(joins()).toEqual([{ type: 'join', peer_id: '987654321', password: 'pw', token: 'tok', ticket: 'v1.p.s' }]);
    expect(save).not.toHaveBeenCalled();
    await say({ type: 'joined' });
    expect(save).toHaveBeenCalledWith('tok', 'm1', 'pw');
    await act(async () => { wire.onLink('up'); });
    expect(host.querySelector('[data-testid="session-bar"]')!.textContent).toContain('Reception PC');
    expect(auth.setSessionActive).toHaveBeenLastCalledWith(true);
  });

  it('starts by itself with the saved password, and forgets one that is refused', async () => {
    vi.spyOn(api.machines, 'getSavedPassword').mockResolvedValue({ password: 'saved' } as never);
    const clear = vi.spyOn(api.machines, 'clearSavedPassword').mockResolvedValue(undefined as never);
    await mount({ has_saved_password: true });
    expect(joins()[0].password).toBe('saved');
    await say({ type: 'error', code: 'unauthorized' });
    expect(clear).toHaveBeenCalledWith('tok', 'm1');
    expect(host.textContent).toContain('The saved password no longer works');
  });

  it('connects to a bare ID, which nothing can be remembered for', async () => {
    await mount(null, '123456789');
    expect(host.textContent).toContain('Connect to 123 456 789');
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    expect(named('Connect').disabled).toBe(true);
    fill(password(), 'pw');
    await submit();
    expect(joins()[0].peer_id).toBe('123456789');
  });

  it('shows whose product it is above the window', async () => {
    await mount();
    expect(host.querySelector('[data-pd-sheet-brand]')!.textContent).toBe('PeerDesk');
  });

  it('covers the picture while the connection is lost, and stays signed in', async () => {
    await mount();
    fill(password(), 'pw'); await submit();
    await say({ type: 'joined' });
    await act(async () => { wire.onLink('up'); });
    await act(async () => { wire.onLink('lost'); });
    expect(host.querySelector('[data-testid="session-notice"]')!.textContent).toContain('Connection lost');
    expect(auth.setSessionActive).toHaveBeenLastCalledWith(true);
    const surface = host.querySelector('[data-testid="viewer-stage"] [tabindex="0"]')!;
    act(() => { surface.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true })); });
    expect(wire.sendInput).not.toHaveBeenCalled();
    act(() => { named('Disconnect').click(); });
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the pointers apart where the host can, unless turned off, also the next time', async () => {
    const open = async (own_pointer?: boolean) => {
      await mount();
      fill(password(), 'pw'); await submit();
      await say({ type: 'joined' });
      await say({ type: 'capabilities', input: true, file_transfer: true, terminal: true, own_pointer });
      await act(async () => { wire.onLink('up'); });
      act(() => named('Keys').click());
    };
    const surface = () => host.querySelector<HTMLElement>('[data-testid="viewer-stage"] [tabindex="0"]')!;
    const leave = () => act(() => { surface().dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
    await open();
    expect(named('Keep our mouse pointers apart')).toBeUndefined();
    expect(wire.setOwnPointer).not.toHaveBeenCalled();
    await say({ type: 'capabilities', input: true, file_transfer: true, terminal: true, own_pointer: true });
    expect(wire.setOwnPointer).toHaveBeenLastCalledWith(true);
    leave();
    expect(wire.sendInput).toHaveBeenLastCalledWith({ type: 'pointer_left' });

    // A connection that came back starts without one at the host.
    wire.setOwnPointer.mockReset();
    await act(async () => { wire.onLink('lost'); });
    await act(async () => { wire.onLink('up'); });
    expect(wire.setOwnPointer).toHaveBeenCalledWith(true);

    wire.sendInput.mockReset();
    if (!named('Keep our mouse pointers apart')) act(() => named('Keys').click());
    act(() => named('Keep our mouse pointers apart').click());
    expect(wire.setOwnPointer).toHaveBeenLastCalledWith(false);
    leave();
    expect(wire.sendInput).not.toHaveBeenCalled();

    act(() => root.unmount());
    root = createRoot(host);
    await open(true);
    expect(named('Keep our mouse pointers apart').getAttribute('aria-checked')).toBe('false');
  });

  it('shows their pointer only when asked to', async () => {
    await mount();
    fill(password(), 'pw'); await submit();
    await say({ type: 'joined' });
    await act(async () => { wire.onLink('up'); });
    act(() => named('Picture').click());
    expect(named('Show their mouse pointer').getAttribute('aria-checked')).toBe('false');
  });

  it('a click on the picture takes the keyboard back from the bar', async () => {
    await mount();
    fill(password(), 'pw'); await submit();
    await say({ type: 'joined' });
    await act(async () => { wire.onLink('up'); });
    act(() => named('Keys').focus());
    const surface = host.querySelector<HTMLElement>('[data-testid="viewer-stage"] [tabindex="0"]')!;
    act(() => { surface.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(surface);
  });

  it('explains a machine without a screen whose terminal is turned off', async () => {
    await mount();
    fill(password(), 'pw'); await submit();
    await say({ type: 'joined' });
    await say({ type: 'session_mode', mode: 'terminal' });
    await say({ type: 'capabilities', input: true, file_transfer: true, terminal: false });
    await act(async () => { wire.onLink('up'); });
    expect(host.textContent).toContain('Terminal access is turned off');
    expect(named('Picture')).toBeUndefined();
  });
});
