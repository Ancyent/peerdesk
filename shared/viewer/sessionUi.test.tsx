// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConnectSheet, type ConnectSheetProps } from './ConnectSheet';
import { EXTRA_PRESETS, PRESETS } from './quality';
import { FullscreenPill, SessionBar, type SessionBarProps } from './SessionBar';
import { SessionNotice } from './SessionNotice';
import { failureOf } from './viewerErrors';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Shows the key and what it was given, so a test reads which text is used. */
const t = (key: string, vars?: Record<string, unknown>) => key.replace('viewer:', '') + (vars ? ` ${Object.values(vars).join(' ')}` : '');

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = (ui: ReactElement) => act(() => root.render(ui));
const named = (name: string) => [...host.querySelectorAll('button')]
  .find(b => (b.getAttribute('aria-label') ?? b.textContent) === name);
const click = (name: string) => act(() => { const b = named(name); if (!b) throw new Error(`no button ${name}`); b.click(); });
const type = (input: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('SessionBar', () => {
  const props = (over: Partial<SessionBarProps> = {}): SessionBarProps => ({
    t, name: 'Reception PC', link: 'up', stats: null,
    displays: [], display: 0, onDisplay: vi.fn(),
    quality: PRESETS.balanced, onQuality: vi.fn(),
    showCursor: true, onShowCursor: vi.fn(), keepNumbers: false, onKeepNumbers: vi.fn(),
    watchOnly: false, onWatchOnly: vi.fn(), onKeys: vi.fn(), onFiles: vi.fn(),
    canClipboard: false, clipboardOpen: false, onClipboard: vi.fn(),
    canAudio: false, audioMuted: false, onAudio: vi.fn(),
    isFullscreen: false, onFullscreen: vi.fn(), onDisconnect: vi.fn(), ...over,
  });
  const bar = (over: Partial<SessionBarProps> = {}) => { const p = props(over); render(<SessionBar {...p} />); return p; };
  const screens = [
    { index: 4, width: 1280, height: 1024, is_primary: false },
    { index: 7, width: 1920, height: 1080, is_primary: true },
  ];

  it('offers files unless the host refused them: an old host says nothing and allows it', () => {
    bar({ canFiles: true }); expect(named('bar.files')).toBeDefined();
    bar({ canFiles: undefined }); expect(named('bar.files')).toBeDefined();
    bar({ canFiles: false }); expect(named('bar.files')).toBeUndefined();
  });

  it('moves the window by its empty parts only when it is the window\'s frame', () => {
    bar();
    expect(host.querySelector('[data-tauri-drag-region]')).toBeNull();
    bar({ windowControls: <button>close it</button> });
    expect(host.querySelector('[data-pd-bar][data-tauri-drag-region]')?.textContent).toContain('close it');
    expect(host.querySelector('button[data-tauri-drag-region]')).toBeNull();
  });

  it('says so when the host refuses mouse and keyboard, and offers no keys', () => {
    bar({ canInput: undefined });
    expect(host.textContent).not.toContain('bar.watching');
    bar({ canInput: false, onKeyboard: vi.fn() });
    expect(host.textContent).toContain('bar.watching');
    expect(named('bar.keys')!.disabled).toBe(true);
    expect(named('bar.keys')!.title).toBe('bar.watchingHost');
    expect(named('bar.keyboard')).toBeUndefined();
  });

  it('names every button, also down a side where there are only icons', () => {
    for (const position of ['top', 'left'] as const) {
      bar({ position, canClipboard: true, canAudio: true, onKeyboard: vi.fn(), displays: screens });
      for (const b of host.querySelectorAll('button')) expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()).not.toBe('');
    }
    expect(host.querySelector('[data-testid="session-bar"]')!.getAttribute('aria-orientation')).toBe('vertical');
  });

  it('shows the clipboard and the sound only where the host announced them', () => {
    bar();
    expect(host.querySelector('[data-role="clipboard-button"], [data-role="audio-button"]')).toBeNull();
    bar({ canClipboard: true, clipboardPending: true, canAudio: true, audioMuted: true, audioBlocked: true });
    expect(host.querySelector('[data-role="clipboard-pending-dot"]')).not.toBeNull();
    expect(host.querySelector('[data-role="audio-blocked-dot"]')).not.toBeNull();
    expect(named('bar.sound')!.title).toBe('audio.blockedTitle');
    expect(named('bar.sound')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('numbers the screens main first, and asks for the one that was clicked', () => {
    const p = bar({ displays: screens, display: 7 });
    const group = host.querySelector('[aria-label="bar.screens"]')!;
    const [one, two] = group.querySelectorAll('button');
    expect(one.title).toBe('bar.screenTitle 1 1920 1080');
    expect(one.getAttribute('aria-pressed')).toBe('true');
    act(() => two.click());
    expect(p.onDisplay).toHaveBeenCalledWith(4);
    bar({ displays: screens, display: 7, displaysHeld: true });
    expect(two.disabled).toBe(true);
    expect(two.title).toBe('bar.screensHeld');
    bar({ displays: screens.slice(0, 1) });
    expect(host.querySelector('[aria-label="bar.screens"]')).toBeNull();
  });

  it('changes the picture, and keeps a custom one within what the host takes', () => {
    const p = bar();
    click('bar.picture');
    expect(named('picture.balanced')!.getAttribute('aria-pressed')).toBe('true');
    click('picture.fast');
    expect(p.onQuality).toHaveBeenLastCalledWith(PRESETS.reaction);
    click('picture.custom');
    // Fixed choices only: no field to type a number into.
    expect(host.querySelector('input[type="number"]')).toBeNull();
    click('picture.keepNumbers');
    expect(p.onKeepNumbers).toHaveBeenCalledWith(true);
    expect(named('picture.save')).toBeUndefined();
  });

  it('offers ready-made pictures for films and motion under Custom', () => {
    const p = bar();
    click('bar.picture');
    click('picture.custom');
    click('picture.movie');
    expect(p.onQuality).toHaveBeenLastCalledWith(EXTRA_PRESETS.movie);
    expect(named('picture.movie')!.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('picture.movieNote');
    click('picture.smooth');
    expect(p.onQuality).toHaveBeenLastCalledWith(EXTRA_PRESETS.smooth);
    click('picture.detail');
    expect(p.onQuality).toHaveBeenLastCalledWith(EXTRA_PRESETS.detail);
    // Every one of them stays within what any host takes.
    for (const q of Object.values(EXTRA_PRESETS)) {
      expect(q.bitrate_kbps).toBeLessThanOrEqual(8000);
      expect(q.fps).toBeLessThanOrEqual(60);
    }
  });

  it('builds your own picture from fixed choices, at full resolution', () => {
    const p = bar();
    click('bar.picture');
    click('picture.custom');
    click('picture.fpsChoice 60');
    expect(p.onQuality).toHaveBeenLastCalledWith({ fps: 60, bitrate_kbps: 2000, max_height: 0 });
    click('picture.mbpsChoice 6');
    expect(p.onQuality).toHaveBeenLastCalledWith({ fps: 60, bitrate_kbps: 6000, max_height: 0 });
    expect(named('picture.fpsChoice 60')!.getAttribute('aria-pressed')).toBe('true');
    expect(named('picture.mbpsChoice 6')!.getAttribute('aria-pressed')).toBe('true');
    // A ready-made one leaves your own choices unpressed, and keeps them for later.
    click('picture.movie');
    expect(named('picture.fpsChoice 60')!.getAttribute('aria-pressed')).toBe('false');
    click('picture.fpsChoice 24');
    expect(p.onQuality).toHaveBeenLastCalledWith({ fps: 24, bitrate_kbps: 6000, max_height: 0 });
  });

  it('closes a popover on Escape, back on its button, and on a click elsewhere', () => {
    bar();
    click('bar.keys');
    const pop = host.querySelector('[role="dialog"]')!;
    act(() => { pop.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(named('bar.keys'));
    click('bar.keys');
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  it('sends keys and closes; sends none while only watching', () => {
    const p = bar();
    click('bar.keys');
    click('keys.ctrlAltDel');
    expect(p.onKeys).toHaveBeenCalledWith('ctrlAltDel');
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    bar({ watchOnly: true });
    click('bar.keys');
    expect(named('keys.ctrlAltDel')!.disabled).toBe(true);
    expect(named('keys.watchOnly')!.getAttribute('aria-checked')).toBe('true');
  });

  it('leaves only the ways out while the connection is gone', () => {
    bar({ link: 'trying', canClipboard: true, canAudio: true, displays: screens });
    const enabled = [...host.querySelectorAll('button')].filter(b => !b.disabled).map(b => b.getAttribute('aria-label'));
    expect(enabled).toEqual(['bar.fullscreen', 'bar.disconnect']);
    expect(host.textContent).toContain('bar.state.trying');
  });

  it('shows how the machine is reached once that is known', () => {
    bar(); expect(host.textContent).toContain('bar.state.connected');
    bar({ stats: { route: 'relay' } as SessionBarProps['stats'] });
    expect(host.textContent).toContain('bar.state.relay');
  });

  it('holds back Ctrl+Alt+Delete only where the host said it cannot take it, and says why', () => {
    const p = bar({ canCtrlAltDel: undefined });
    click('bar.keys');
    expect(named('keys.ctrlAltDel')!.disabled).toBe(false);
    expect(host.textContent).not.toContain('keys.ctrlAltDelNote');
    render(<SessionBar {...p} canCtrlAltDel={false} />);
    const off = named('keys.ctrlAltDel')!;
    expect(off.disabled).toBe(true);
    expect(document.getElementById(off.getAttribute('aria-describedby')!)!.textContent).toBe('keys.ctrlAltDelNote');
    expect(named('keys.windows')!.disabled).toBe(false);
  });

  it('offers a Mac its own shortcuts, and no Command as Ctrl between two Macs', () => {
    const onKeys = vi.fn();
    const p = bar({ toMac: true, canCtrlAltDel: false, onCmdAsCtrl: vi.fn(), onKeys });
    click('bar.keys');
    for (const k of ['keys.cmdSpace', 'keys.cmdTab', 'keys.forceQuit']) expect(named(k)).toBeDefined();
    for (const k of ['keys.ctrlAltDel', 'keys.windows', 'keys.altTab']) expect(named(k)).toBeUndefined();
    expect(host.textContent).not.toContain('keys.ctrlAltDelNote');
    expect(host.textContent).not.toContain('keys.cmdAsCtrl');
    render(<SessionBar {...p} toMac={false} />);
    expect(host.textContent).toContain('keys.cmdAsCtrl');
    render(<SessionBar {...p} toMac={false} onCmdAsCtrl={undefined} />);
    expect(host.textContent).not.toContain('keys.cmdAsCtrl');
  });

  it('leaves room at its left end only when it is across the window', () => {
    const pad = () => host.querySelector<HTMLElement>('[data-pd-bar]')!.style.paddingLeft;
    bar({ lead: 86 }); expect(pad()).toBe('86px');
    bar({ lead: 86, position: 'left' }); expect(pad()).toBe('');
  });

  it('offers nothing about pictures or keys for a machine without a screen', () => {
    bar({ terminal: true, displays: screens });
    expect(named('bar.picture')).toBeUndefined();
    expect(named('bar.keys')).toBeUndefined();
    expect(host.querySelector('[aria-label="bar.screens"]')).toBeNull();
    expect(named('bar.disconnect')).toBeDefined();
  });

  it('keeps a way back to the bar in full screen', () => {
    const onBar = vi.fn(); const onLeave = vi.fn();
    render(<FullscreenPill t={t} name="Reception PC" barOpen={false} onBar={onBar} onLeave={onLeave} />);
    click('Reception PC'); click('bar.leaveFullscreen');
    expect(onBar).toHaveBeenCalled(); expect(onLeave).toHaveBeenCalled();
  });
});

describe('ConnectSheet', () => {
  const sheet = (over: Partial<ConnectSheetProps> = {}) => {
    const p: ConnectSheetProps = {
      t, name: 'Reception PC', phase: 'idle', waiting: false, failure: null, usingSaved: false, canRemember: true,
      onConnect: vi.fn(), onAgain: vi.fn(), onClose: vi.fn(), ...over,
    };
    render(<ConnectSheet {...p} />);
    return p;
  };
  const password = () => host.querySelector<HTMLInputElement>('input[type="password"]')!;
  const submit = () => act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });

  it('asks for the password, and whether to remember it', () => {
    const p = sheet();
    expect(document.activeElement).toBe(password());
    submit();
    expect(p.onConnect).not.toHaveBeenCalled();
    type(password(), 'pw1');
    act(() => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    submit();
    expect(p.onConnect).toHaveBeenCalledWith('pw1', true);
  });

  it('offers no remembering for a machine the account does not have', () => {
    const p = sheet({ canRemember: false });
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    type(password(), 'pw1'); submit();
    expect(p.onConnect).toHaveBeenCalledWith('pw1', false);
  });

  it('keeps a wrong password on the field, until it is typed again', () => {
    const failure = failureOf({ type: 'error', code: 'unauthorized' });
    sheet({ phase: 'failed', failure });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('sheet.wrong');
    expect(password().getAttribute('aria-invalid')).toBe('true');
    type(password(), 'x');
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('says a saved password was forgotten rather than mistyped', () => {
    sheet({ phase: 'failed', failure: failureOf({ type: 'error', code: 'unauthorized' }), savedRefused: true });
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('sheet.savedRefused');
  });

  it('tells what it waits for, and can be cancelled', () => {
    const p = sheet({ phase: 'asking', usingSaved: true });
    expect(host.textContent).toContain('sheet.usingSaved');
    sheet({ phase: 'asking', waiting: true });
    expect(host.textContent).toContain('sheet.waiting');
    sheet({ phase: 'opening', onClose: p.onClose });
    expect(host.textContent).toContain('sheet.opening');
    click('sheet.cancel');
    expect(p.onClose).toHaveBeenCalled();
  });

  it('keeps the keyboard in the window when the form gives way', () => {
    sheet({ phase: 'asking' });
    expect(document.activeElement).toBe(host.querySelector('[data-testid="connect-sheet"]'));
  });

  it('offers the next step for each way it can end', () => {
    let p = sheet({ phase: 'failed', failure: failureOf({ type: 'denied' }) });
    expect(host.textContent).toContain('sheet.declined');
    click('sheet.askAgain'); expect(p.onAgain).toHaveBeenCalled();

    sheet({ phase: 'failed', failure: failureOf({ type: 'error', code: 'not_found' }), lastSeen: '2 hr. ago' });
    expect(host.textContent).toContain('sheet.notAnsweringSeen 2 hr. ago');
    expect(document.activeElement).toBe(named('sheet.tryAgain'));

    p = sheet({ phase: 'failed', failure: failureOf({ type: 'error', code: 'ticket_required' }), onOtherAccount: vi.fn() });
    expect(named('sheet.tryAgain')).toBeUndefined();
    click('sheet.otherAccount'); expect(p.onOtherAccount).toHaveBeenCalled();

    sheet({ phase: 'failed', failure: failureOf({ type: 'error', code: 'odd_code' }) });
    expect(host.textContent).toContain('errors.generic odd_code');
  });
});

describe('SessionNotice', () => {
  const onAgain = vi.fn(); const onClose = vi.fn();
  const notice = (kind: 'lost' | 'gaveUp' | 'taken' | 'ended', takenBy: string | null = null) =>
    render(<SessionNotice t={t} name="Reception PC" kind={kind} takenBy={takenBy} onAgain={onAgain} onClose={onClose} />);

  it('comes back by itself when lost, and only offers to stop', () => {
    notice('lost');
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['bar.disconnect']);
    // It comes up while someone types: their next Enter must not land on it.
    expect(document.activeElement).toBe(host.querySelector('[role="alertdialog"]'));
  });

  it('asks once it gave up', () => {
    notice('gaveUp');
    click('sheet.tryAgain'); expect(onAgain).toHaveBeenCalled();
  });

  it('names who took over, when known, and can take it back', () => {
    notice('taken', 'Ana Pop');
    expect(host.textContent).toContain('notice.takenBy Ana Pop');
    notice('ended');
    expect(host.textContent).toContain('notice.ended Reception PC');
    expect(host.textContent).toContain('notice.connectAgain');
    notice('taken');
    expect(host.querySelector('h1')!.textContent).toBe('notice.taken');
    click('notice.takeBack'); click('sheet.close');
    expect(onClose).toHaveBeenCalled();
  });
});
