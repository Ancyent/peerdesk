// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => Object.defineProperty(navigator, 'userAgent', { value: 'Macintosh; Intel Mac OS X 10_15_7', configurable: true }));

import { useRemoteKeys } from './useRemoteKeys';

let root: Root;
let sent: string[] = [];
type Options = Partial<Parameters<typeof useRemoteKeys>[0]>;
function Screen(o: Options) {
  return <div tabIndex={0} {...useRemoteKeys({ enabled: true, toMac: false, cmdAsCtrl: true, send: e => sent.push(`${e.type} ${e.code}`), ...o })} />;
}
const show = (o: Options = {}) => {
  sent = [];
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root.render(<Screen {...o} />));
};
const el = () => document.querySelector<HTMLElement>('[tabindex]')!;
const key = (type: string, k: string, code: string, metaKey = false) => {
  const e = new KeyboardEvent(type, { key: k, code, metaKey, bubbles: true, cancelable: true });
  act(() => { el().dispatchEvent(e); });
  return e.defaultPrevented;
};
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('the keyboard of the remote screen, on a Mac', () => {
  it('copies there with Command+C, letting go of C at once', () => {
    show();
    expect(key('keydown', 'Meta', 'MetaLeft', true)).toBe(true);
    expect(key('keydown', 'c', 'KeyC', true)).toBe(true);
    key('keyup', 'Meta', 'MetaLeft');
    expect(sent).toEqual(['key_down ControlLeft', 'key_down KeyC', 'key_up KeyC', 'key_up ControlLeft']);
  });

  it('leaves Command+Q to this Mac', () => {
    show();
    expect(key('keydown', 'q', 'KeyQ', true)).toBe(false);
    expect(sent).toEqual([]);
  });

  it('sends what was copied here before Command+V pastes it', async () => {
    let copied!: () => void;
    show({ beforePaste: () => new Promise<void>(r => { copied = r; }) });
    key('keydown', 'v', 'KeyV', true);
    expect(sent).toEqual([]);
    await act(async () => { copied(); await Promise.resolve(); await Promise.resolve(); });
    expect(sent).toEqual(['key_down KeyV', 'key_up KeyV']);
  });

  it('lets go of everything when the keyboard goes elsewhere', () => {
    show();
    key('keydown', 'Shift', 'ShiftLeft');
    act(() => { el().focus(); el().blur(); });
    expect(sent).toEqual(['key_down ShiftLeft', 'key_up ShiftLeft']);
  });

  it('lets go of everything when the window is left, where only the window says so', () => {
    show();
    key('keydown', 'Meta', 'MetaLeft', true);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(sent).toEqual(['key_down ControlLeft', 'key_up ControlLeft']);
  });

  it('sends nothing while only watching', () => {
    show({ enabled: false });
    expect(key('keydown', 'a', 'KeyA')).toBe(false);
    act(() => { el().focus(); el().blur(); });
    expect(sent).toEqual([]);
  });
});
