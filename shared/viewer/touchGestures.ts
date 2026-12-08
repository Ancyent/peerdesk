/** Turns touch input on the remote screen into mouse input for the host.
 *
 *  The gestures are the ones phone remote-desktop apps settle on:
 *  - tap: left click where the finger was;
 *  - press and hold (no movement): right click there;
 *  - one finger moved: a left-button drag, ending where the finger lifts;
 *  - two fingers moved: scroll, in the direction content follows the fingers.
 *
 *  Pure logic with no DOM: the caller feeds it touch points in client pixels
 *  and a clock, and forwards what it emits. Positions stay in client pixels;
 *  mapping them onto the remote screen is the caller's job, the same mapping
 *  its mouse handler uses. */

export interface TouchPoint { id: number; x: number; y: number; }

export type GestureOutput =
  | { type: 'move'; x: number; y: number }
  | { type: 'down'; button: number }
  | { type: 'up'; button: number }
  | { type: 'scroll'; dx: number; dy: number };

export interface GestureOptions {
  /** Finger travel, in px, after which a touch is a drag and not a tap. */
  slop?: number;
  /** How long a still finger must stay down to count as a right click, ms. */
  longPressMs?: number;
  /** Finger travel, in px, per scroll step sent to the host. */
  scrollStepPx?: number;
}

const LEFT = 0;
const RIGHT = 2;

type State =
  | { kind: 'idle' }
  | { kind: 'pending'; start: TouchPoint; at: number }
  | { kind: 'dragging'; id: number }
  | { kind: 'held' }
  | { kind: 'scrolling'; cx: number; cy: number; accX: number; accY: number };

export class TouchGestures {
  private state: State = { kind: 'idle' };
  private readonly slop: number;
  private readonly longPressMs: number;
  private readonly step: number;
  private readonly emit: (o: GestureOutput) => void;

  constructor(emit: (o: GestureOutput) => void, opts: GestureOptions = {}) {
    this.emit = emit;
    this.slop = opts.slop ?? 10;
    this.longPressMs = opts.longPressMs ?? 500;
    this.step = opts.scrollStepPx ?? 40;
  }

  /** `touches` is every finger now on the surface (TouchEvent.touches). */
  start(touches: TouchPoint[], now: number): void {
    if (touches.length >= 2) {
      // A second finger turns a not-yet-decided touch into a scroll. A drag
      // already under way keeps going: lifting the button mid-drag would drop
      // whatever is being dragged somewhere unexpected.
      if (this.state.kind === 'pending' || this.state.kind === 'idle') {
        const c = centroid(touches);
        this.state = { kind: 'scrolling', cx: c.x, cy: c.y, accX: 0, accY: 0 };
      }
      return;
    }
    if (this.state.kind === 'idle') {
      this.state = { kind: 'pending', start: touches[0], at: now };
    }
  }

  move(touches: TouchPoint[]): void {
    const s = this.state;
    if (s.kind === 'pending') {
      const p = touches.find(t => t.id === s.start.id);
      if (!p || dist(p, s.start) <= this.slop) return;
      this.emit({ type: 'move', x: s.start.x, y: s.start.y });
      this.emit({ type: 'down', button: LEFT });
      this.emit({ type: 'move', x: p.x, y: p.y });
      this.state = { kind: 'dragging', id: s.start.id };
    } else if (s.kind === 'dragging') {
      const p = touches.find(t => t.id === s.id);
      if (p) this.emit({ type: 'move', x: p.x, y: p.y });
    } else if (s.kind === 'scrolling' && touches.length >= 2) {
      const c = centroid(touches);
      s.accX += c.x - s.cx;
      s.accY += c.y - s.cy;
      s.cx = c.x;
      s.cy = c.y;
      const sx = Math.trunc(s.accX / this.step);
      const sy = Math.trunc(s.accY / this.step);
      if (sx !== 0 || sy !== 0) {
        s.accX -= sx * this.step;
        s.accY -= sy * this.step;
        // Content follows the fingers: dragging up scrolls down.
        this.emit({ type: 'scroll', dx: -sx, dy: -sy });
      }
    }
  }

  /** Called on a timer while a finger is down; fires the right click once
   *  the finger has stayed put long enough. */
  tick(now: number): void {
    const s = this.state;
    if (s.kind !== 'pending' || now - s.at < this.longPressMs) return;
    this.emit({ type: 'move', x: s.start.x, y: s.start.y });
    this.emit({ type: 'down', button: RIGHT });
    this.emit({ type: 'up', button: RIGHT });
    this.state = { kind: 'held' };
  }

  /** `remaining` is the fingers still on the surface after this one lifted. */
  end(remaining: TouchPoint[], now: number): void {
    const s = this.state;
    if (s.kind === 'pending') {
      if (now - s.at >= this.longPressMs) {
        this.tick(now);
      } else {
        this.emit({ type: 'move', x: s.start.x, y: s.start.y });
        this.emit({ type: 'down', button: LEFT });
        this.emit({ type: 'up', button: LEFT });
      }
    } else if (s.kind === 'dragging') {
      this.emit({ type: 'up', button: LEFT });
    }
    if (remaining.length === 0) this.state = { kind: 'idle' };
    else if (this.state.kind !== 'scrolling') this.state = { kind: 'held' };
  }

  /** The OS took the touch away (an incoming call, a system gesture). A drag
   *  in progress is released rather than left with the button down. */
  cancel(): void {
    if (this.state.kind === 'dragging') this.emit({ type: 'up', button: LEFT });
    this.state = { kind: 'idle' };
  }
}

function dist(a: TouchPoint, b: TouchPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function centroid(ts: TouchPoint[]): { x: number; y: number } {
  const n = ts.length;
  return { x: ts.reduce((s, t) => s + t.x, 0) / n, y: ts.reduce((s, t) => s + t.y, 0) / n };
}
