import { describe, it, expect } from 'vitest';
import { KeyGate, isPasteShortcut } from './keyGate';

const key = (over: Partial<Parameters<typeof isPasteShortcut>[0]>) => ({
  key: 'v', code: 'KeyV', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...over,
});

describe('isPasteShortcut', () => {
  it('recognises Ctrl+V, Cmd+V and Shift+Insert', () => {
    expect(isPasteShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isPasteShortcut(key({ metaKey: true }))).toBe(true);
    expect(isPasteShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isPasteShortcut(key({ key: 'Insert', code: 'Insert', shiftKey: true }))).toBe(true);
    // A non-QWERTY layout still reports the physical key.
    expect(isPasteShortcut(key({ key: 'ь', ctrlKey: true }))).toBe(true);
  });

  it('ignores plain v, AltGr combinations and other shortcuts', () => {
    expect(isPasteShortcut(key({}))).toBe(false);
    expect(isPasteShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isPasteShortcut(key({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBe(false);
    expect(isPasteShortcut(key({ key: 'Insert', code: 'Insert', ctrlKey: true }))).toBe(false);
  });
});

describe('KeyGate', () => {
  it('passes keys straight through when nothing is held', () => {
    const sent: string[] = [];
    const g = new KeyGate();
    g.run(() => sent.push('a'));
    expect(sent).toEqual(['a']);
  });

  it('holds the paste and everything after it until the clipboard is sent, in order', async () => {
    const sent: string[] = [];
    const g = new KeyGate();
    let release!: () => void;
    const before = new Promise<void>(r => { release = r; });
    g.run(() => sent.push('ctrl down'));
    g.hold(before, () => sent.push('v down'));
    g.run(() => sent.push('v up'));
    g.run(() => sent.push('ctrl up'));
    expect(sent).toEqual(['ctrl down']);
    expect(g.holding).toBe(true);
    release();
    await before;
    await Promise.resolve();
    expect(sent).toEqual(['ctrl down', 'v down', 'v up', 'ctrl up']);
    expect(g.holding).toBe(false);
  });

  it('releases the keys even if reading the clipboard failed', async () => {
    const sent: string[] = [];
    const g = new KeyGate();
    const before = Promise.reject(new Error('denied'));
    g.hold(before, () => sent.push('v down'));
    await before.catch(() => {});
    await Promise.resolve();
    expect(sent).toEqual(['v down']);
  });

  it('queues a second paste behind the first', async () => {
    const sent: string[] = [];
    const g = new KeyGate();
    let release!: () => void;
    const before = new Promise<void>(r => { release = r; });
    g.hold(before, () => sent.push('paste 1'));
    g.hold(Promise.resolve(), () => sent.push('paste 2'));
    expect(sent).toEqual([]);
    release();
    await before;
    await Promise.resolve();
    expect(sent).toEqual(['paste 1', 'paste 2']);
  });
});
