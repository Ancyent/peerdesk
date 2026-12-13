import { describe, it, expect } from 'vitest';
import { TouchGestures, type GestureOutput } from './touchGestures';
import { SENTINEL, rearm, typedKeys } from './softKeyboard';
import { pxToNorm } from './viewerGeom';
import { pressWith } from './stickyKeys';
import { MAX_ZOOM, NO_ZOOM, zoomBy } from './zoom';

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

describe('two fingers, where they can also zoom', () => {
  const pinchRig = (zoomed = false) => {
    const out: GestureOutput[] = [];
    return { out, g: new TouchGestures(o => out.push(o), { zoomed: () => zoomed }) };
  };

  it('zoom when they spread, also with one of them resting', () => {
    const { g, out } = pinchRig();
    g.start([P(1, 100, 100), P(2, 200, 100)], 0);
    g.move([P(1, 100, 100), P(2, 220, 100)]);
    g.move([P(1, 100, 100), P(2, 340, 100)]);
    expect(out).toEqual([{ type: 'zoom', x: 220, y: 100, dx: 60, dy: 0, factor: 2 }]);
  });

  it('scroll when they move together', () => {
    const { g, out } = pinchRig();
    g.start([P(1, 100, 200), P(2, 160, 200)], 0);
    g.move([P(1, 100, 180), P(2, 161, 180)]);
    g.move([P(1, 100, 120), P(2, 190, 120)]);
    expect(out).toEqual([{ type: 'scroll', dx: -0, dy: 2 }]);
  });

  it('move the picture when it is zoomed in', () => {
    const { g, out } = pinchRig(true);
    g.start([P(1, 100, 200), P(2, 160, 200)], 0);
    g.move([P(1, 100, 180), P(2, 160, 180)]);
    g.move([P(1, 90, 150), P(2, 150, 150)]);
    expect(out).toEqual([{ type: 'zoom', x: 120, y: 150, dx: -10, dy: -30, factor: 1 }]);
  });

  it('leave nothing behind for the finger lifted last', () => {
    const { g, out } = pinchRig();
    g.start([P(1, 100, 100), P(2, 200, 100)], 0);
    g.move([P(1, 100, 100), P(2, 260, 100)]);
    g.end([P(1, 100, 100)], 100);
    g.move([P(1, 160, 160)]);
    g.end([], 900);
    expect(out).toEqual([]);
  });
});

describe('the zoomed picture', () => {
  const box = { width: 400, height: 600 };
  const video = { width: 1600, height: 900 }; // drawn 400x225, from y 187.5
  const pinch = (factor: number, x: number, y: number, dx = 0, dy = 0) => ({ factor, x, y, dx, dy });

  it('keeps what is under the fingers there', () => {
    const z = zoomBy(NO_ZOOM, pinch(4, 100, 300), box, video);
    expect(z.scale).toBe(4);
    expect(z.x + 100 * 4).toBe(100);
    expect(z.y + 300 * 4).toBe(300);
  });

  it('fills the box as soon as it can, and stays in the middle until then', () => {
    expect(zoomBy(NO_ZOOM, pinch(2, 10, 0), box, video)).toEqual({ scale: 2, x: -10, y: -300 });
    const z = zoomBy({ scale: 4, x: 0, y: -900 }, pinch(1, 200, 300, -5000, 900), box, video);
    expect(z).toEqual({ scale: 4, x: -1200, y: -750 });
  });

  it('goes back to no zoom at all, and never past the most there is', () => {
    expect(zoomBy({ scale: 2, x: -50, y: -300 }, pinch(0.2, 10, 10), box, video)).toEqual(NO_ZOOM);
    expect(zoomBy(NO_ZOOM, pinch(50, 10, 300), box, video).scale).toBe(MAX_ZOOM);
  });
});

describe('modifiers for the next key', () => {
  const said = (events: Array<{ type: string; code: string; key: string }>) => events.map(e => `${e.type === 'key_down' ? '+' : '-'}${e.code || e.key}`);

  it('go around it and are let go of', () => {
    expect(said(pressWith(['Control', 'Shift'], { key: 'Escape', code: 'Escape' })))
      .toEqual(['+ControlLeft', '+ShiftLeft', '+Escape', '-Escape', '-ShiftLeft', '-ControlLeft']);
  });

  it('turn a typed letter into its key, whatever its case', () => {
    expect(pressWith(['Control'], { key: 'C', code: '' })[1]).toEqual({ type: 'key_down', key: 'c', code: 'KeyC' });
    expect(pressWith(['Meta'], { key: '1', code: '' })[1]).toEqual({ type: 'key_down', key: '1', code: 'Digit1' });
  });

  it('leave plain typing as it was: the character, with no key', () => {
    expect(pressWith([], { key: 'C', code: '' })).toEqual([{ type: 'key_down', key: 'C', code: '' }, { type: 'key_up', key: 'C', code: '' }]);
  });
});
