import { describe, it, expect } from 'vitest';
import { TouchGestures, type GestureOutput } from './touchGestures';
import { SENTINEL, rearm, typedKeys } from './softKeyboard';
import { pxToNorm } from './viewerGeom';

function rig() {
  const out: GestureOutput[] = [];
  const g = new TouchGestures(o => out.push(o));
  return { g, out };
}
const P = (id: number, x: number, y: number) => ({ id, x, y });

describe('TouchGestures', () => {
  it('a quick tap is a left click where the finger was', () => {
    const { g, out } = rig();
    g.start([P(1, 100, 50)], 0);
    g.end([], 120);
    expect(out).toEqual([
      { type: 'move', x: 100, y: 50 },
      { type: 'down', button: 0 },
      { type: 'up', button: 0 },
    ]);
  });

  it('a small wobble is still a tap', () => {
    const { g, out } = rig();
    g.start([P(1, 100, 50)], 0);
    g.move([P(1, 104, 53)]);
    g.end([], 100);
    expect(out.map(o => o.type)).toEqual(['move', 'down', 'up']);
  });

  it('holding still is a right click, sent once, and lifting adds nothing', () => {
    const { g, out } = rig();
    g.start([P(1, 10, 20)], 0);
    g.tick(300);
    expect(out).toEqual([]);
    g.tick(600);
    g.tick(900);
    g.end([], 1000);
    expect(out).toEqual([
      { type: 'move', x: 10, y: 20 },
      { type: 'down', button: 2 },
      { type: 'up', button: 2 },
    ]);
  });

  it('a held finger lifted before the timer ran still counts as a right click', () => {
    const { g, out } = rig();
    g.start([P(1, 10, 20)], 0);
    g.end([], 700);
    expect(out.find(o => o.type === 'down')).toEqual({ type: 'down', button: 2 });
  });

  it('one moving finger drags with the left button from where it started', () => {
    const { g, out } = rig();
    g.start([P(1, 0, 0)], 0);
    g.move([P(1, 30, 0)]);
    g.move([P(1, 60, 10)]);
    g.tick(2000); // no right click once dragging
    g.end([], 2100);
    expect(out).toEqual([
      { type: 'move', x: 0, y: 0 },
      { type: 'down', button: 0 },
      { type: 'move', x: 30, y: 0 },
      { type: 'move', x: 60, y: 10 },
      { type: 'up', button: 0 },
    ]);
  });

  it('two fingers scroll in steps, content following the fingers, and never click', () => {
    const { g, out } = rig();
    g.start([P(1, 100, 300)], 0);
    g.start([P(1, 100, 300), P(2, 200, 300)], 10);
    g.move([P(1, 100, 250), P(2, 200, 250)]); // up 50px: one step
    g.move([P(1, 100, 210), P(2, 200, 210)]); // up 40 more (90 total): two steps in all
    g.end([P(2, 200, 210)], 100);
    g.end([], 110);
    expect(out.map(o => o.type)).toEqual(['scroll', 'scroll']);
    expect(out.every(o => o.type === 'scroll' && o.dy === 1)).toBe(true);
  });

  it('a cancelled drag releases the button', () => {
    const { g, out } = rig();
    g.start([P(1, 0, 0)], 0);
    g.move([P(1, 50, 0)]);
    g.cancel();
    expect(out[out.length - 1]).toEqual({ type: 'up', button: 0 });
  });
});

describe('soft keyboard', () => {
  it('sends typed characters as character keys', () => {
    expect(typedKeys(SENTINEL, SENTINEL + 'hi')).toEqual([
      { key: 'h', code: '' }, { key: 'i', code: '' },
    ]);
  });

  it('turns a Backspace on an empty field into a Backspace', () => {
    expect(typedKeys(SENTINEL, SENTINEL.slice(1))).toEqual([{ key: 'Backspace', code: 'Backspace' }]);
  });

  it('turns a suggestion that rewrites a word into Backspaces plus the new word', () => {
    expect(typedKeys(SENTINEL + 'teh', SENTINEL + 'the ')).toEqual([
      { key: 'Backspace', code: 'Backspace' }, { key: 'Backspace', code: 'Backspace' },
      { key: 'h', code: '' }, { key: 'e', code: '' }, { key: ' ', code: '' },
    ]);
  });

  it('sends a new line as Enter', () => {
    expect(typedKeys(SENTINEL, SENTINEL + '\n')).toEqual([{ key: 'Enter', code: 'Enter' }]);
  });

  it('re-arms the sentinel once it was eaten, and keeps the field short', () => {
    expect(rearm(SENTINEL.slice(2))).toBe(SENTINEL);
    expect(rearm(SENTINEL + 'abc')).toBe(SENTINEL + 'abc');
    expect(rearm(SENTINEL + 'x'.repeat(100))).toBe(SENTINEL);
  });
});

describe('pxToNorm', () => {
  it('maps a point on a letterboxed video to 0..1 of the remote screen', () => {
    // 200x100 element showing a 100x100 video: 50px bars left and right.
    expect(pxToNorm(100, 50, { width: 200, height: 100 }, 100, 100)).toEqual({ x: 0.5, y: 0.5 });
    expect(pxToNorm(50, 0, { width: 200, height: 100 }, 100, 100)).toEqual({ x: 0, y: 0 });
  });

  it('is null until the video size is known', () => {
    expect(pxToNorm(1, 1, { width: 10, height: 10 }, 0, 0)).toBeNull();
  });
});
