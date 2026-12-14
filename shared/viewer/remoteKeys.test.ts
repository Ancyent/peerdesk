import { describe, it, expect } from 'vitest';
import { RemoteKeys, type KeyRules } from './remoteKeys';

const key = (k: string, code = `Key${k.toUpperCase()}`, metaKey = false) => ({ key: k, code, metaKey });
const CMD = { key: 'Meta', code: 'MetaLeft', metaKey: true };
const CTRL = { key: 'Control', code: 'ControlLeft', metaKey: false };
const toPc: KeyRules = { fromMac: true, toMac: false, cmdAsCtrl: true };
const toMac: KeyRules = { fromMac: true, toMac: true, cmdAsCtrl: true };
const pcToPc: KeyRules = { fromMac: false, toMac: false, cmdAsCtrl: true };
const said = (out: Array<{ type: string; code: string }> | null) => out?.map(e => `${e.type === 'key_down' ? '+' : '-'}${e.code}`).join(' ');

describe('keys for the other machine', () => {
  it('sends Command+C from a Mac as Ctrl+C, and lets go of C at once', () => {
    const k = new RemoteKeys();
    expect(said(k.press(CMD, toPc))).toBe('+ControlLeft');
    expect(k.press(key('c', 'KeyC', true), toPc)).toEqual([
      { type: 'key_down', key: 'c', code: 'KeyC' }, { type: 'key_up', key: 'c', code: 'KeyC' },
    ]);
    // Chrome does send this one sometimes; it is already up there.
    expect(said(k.release(key('c', 'KeyC', true), toPc))).toBe('');
    expect(k.release({ ...CMD, metaKey: false }, toPc)).toEqual([{ type: 'key_up', key: 'Control', code: 'ControlLeft' }]);
    expect(k.releaseAll()).toEqual([]);
  });

  it('keeps Command as the Windows key when asked to, and Ctrl as Ctrl always', () => {
    const k = new RemoteKeys();
    expect(said(k.press(CMD, { ...toPc, cmdAsCtrl: false }))).toBe('+MetaLeft');
    expect(said(k.press(CTRL, toPc))).toBe('+ControlLeft');
  });

  it('crosses the two for another Mac, which crosses them back, whatever the setting says', () => {
    for (const cmdAsCtrl of [true, false]) {
      const k = new RemoteKeys();
      expect(said(k.press(CMD, { ...toMac, cmdAsCtrl }))).toBe('+ControlLeft');
      expect(said(k.press(CTRL, { ...toMac, cmdAsCtrl }))).toBe('+MetaLeft');
    }
  });

  it('changes nothing for a keyboard that is not a Mac\'s', () => {
    const k = new RemoteKeys();
    const win = { key: 'Meta', code: 'MetaLeft', metaKey: true };
    for (const rules of [pcToPc, { ...pcToPc, toMac: true }]) {
      expect(said(k.press(win, rules))).toBe('+MetaLeft');
      expect(said(k.press(key('q', 'KeyQ', true), rules))).toBe('+KeyQ');
      expect(said(k.release(key('q', 'KeyQ', true), rules))).toBe('-KeyQ');
      expect(said(k.press(CTRL, rules))).toBe('+ControlLeft');
      expect(said(k.release(CTRL, rules))).toBe('-ControlLeft');
      expect(said(k.release(win, rules))).toBe('-MetaLeft');
    }
  });

  it('lets go of a letter that was held when Command went down', () => {
    const k = new RemoteKeys();
    k.press(key('a'), toPc);
    k.press({ key: 'Shift', code: 'ShiftLeft', metaKey: false }, toPc);
    k.press(CMD, toPc);
    expect(said(k.release({ ...CMD, metaKey: false }, toPc))).toBe('-KeyA -ControlLeft');
    expect(said(k.releaseAll())).toBe('-ShiftLeft');
  });

  it('lets go of everything when the window is left, once', () => {
    const k = new RemoteKeys();
    k.press({ key: 'Alt', code: 'AltLeft', metaKey: false }, pcToPc);
    k.press(key('Tab', 'Tab'), pcToPc);
    expect(said(k.releaseAll())).toBe('-Tab -AltLeft');
    expect(k.releaseAll()).toEqual([]);
    expect(said(k.release({ key: 'Alt', code: 'AltLeft', metaKey: false }, pcToPc))).toBe('');
  });

  it('brings up the key that went down, after the setting changed under it', () => {
    const k = new RemoteKeys();
    k.press(CMD, toPc);
    expect(said(k.release({ ...CMD, metaKey: false }, { ...toPc, cmdAsCtrl: false }))).toBe('-ControlLeft');
  });

  it('leaves quit, hide and minimize to the Mac, by letter and not by place', () => {
    const k = new RemoteKeys();
    expect(k.press(key('q', 'KeyA', true), toPc)).toBeNull();
    expect(k.press(key('H', 'KeyH', true), toMac)).toBeNull();
    expect(k.press(key('m', 'Semicolon', true), toPc)).toBeNull();
    k.press({ key: 'Shift', code: 'ShiftLeft', metaKey: true }, toPc);
    expect(said(k.press(key('m', 'KeyM', true), toPc))).toBe('+KeyM -KeyM');
    expect(said(k.press(key('w', 'KeyW', true), toPc))).toBe('+KeyW -KeyW');
    expect(said(k.press(key('q'), toPc))).toBe('+KeyQ');
  });

  const OPTION = { key: 'Alt', code: 'AltLeft', metaKey: false };
  const typed = (out: Array<{ type: string; key: string }> | null) => out?.map(e => `${e.type === 'key_down' ? '+' : '-'}${e.key}`).join(' ');

  it('writes what Option writes on a Mac, without opening the menu there', () => {
    const k = new RemoteKeys();
    k.press(OPTION, toPc);
    expect(k.press(key('@', 'KeyL'), toPc)!.slice(-1)).toEqual([{ type: 'key_down', key: '@', code: '' }]);
    expect(typed(k.release(key('@', 'KeyL'), toPc))).toBe('-@');
    expect(typed(k.press(key('ł', 'KeyL'), toPc))).toBe('+ł');
    expect(typed(k.release(key('ł', 'KeyL'), toPc))).toBe('-ł');
    expect(said(k.release(OPTION, toPc))).toBe('');

    k.press(OPTION, toPc);
    expect(typed(k.press(key('|', 'Digit7'), toPc))).toBe('+Control -Control -Alt +|');
  });

  it('still has Alt shortcuts, also after a character', () => {
    const k = new RemoteKeys();
    k.press(OPTION, toPc);
    expect(said(k.press(key('ƒ', 'KeyF'), toPc))).toBe('+KeyF');
    k.release(key('ƒ', 'KeyF'), toPc);
    k.press(key('[', 'Digit5'), toPc);
    k.release(key('[', 'Digit5'), toPc);
    expect(said(k.press(key('Tab', 'Tab'), toPc))).toBe('+AltLeft +Tab');
    expect(said(k.release(OPTION, toPc))).toBe('-AltLeft');
    // Between two Macs Option is the same key.
    const mac = new RemoteKeys();
    mac.press(OPTION, toMac);
    expect(said(mac.press(key('@', 'KeyL'), toMac))).toBe('+KeyL');
  });

  it('lets go of the character when its key goes on repeating without Option', () => {
    const k = new RemoteKeys();
    k.press(OPTION, toPc);
    k.press(key('@', 'KeyL'), toPc);
    k.release(OPTION, toPc);
    expect(typed(k.press(key('l', 'KeyL'), toPc))).toBe('-@ +l');
  });

  it('writes what AltGr writes on a PC, where a Mac would see Command and Option', () => {
    const pcToMac = { ...pcToPc, toMac: true };
    const altGr = { key: 'AltGraph', code: 'AltRight', metaKey: false };
    const k = new RemoteKeys();
    k.press(CTRL, pcToMac);
    k.press(altGr, pcToMac);
    expect(typed(k.press(key('@', 'KeyQ'), pcToMac))).toBe('-AltGraph -Control +@');
    expect(typed(k.release(key('@', 'KeyQ'), pcToMac))).toBe('-@');
    expect(said(k.release(CTRL, pcToMac))).toBe('');
    expect(said(k.release(altGr, pcToMac))).toBe('');
    expect(said(k.press(CTRL, pcToMac))).toBe('+ControlLeft');
    expect(said(k.press(key('c'), pcToMac))).toBe('+KeyC');
    // To another PC it stays AltGr.
    const pc = new RemoteKeys();
    pc.press(CTRL, pcToPc);
    pc.press(altGr, pcToPc);
    expect(said(pc.press(key('@', 'KeyQ'), pcToPc))).toBe('+KeyQ');
  });

  it('knows a key without a code by its letter', () => {
    const k = new RemoteKeys();
    k.press({ key: 'x', code: '', metaKey: false }, pcToPc);
    expect(k.release({ key: 'x', code: '', metaKey: false }, pcToPc)).toEqual([{ type: 'key_up', key: 'x', code: '' }]);
  });
});
