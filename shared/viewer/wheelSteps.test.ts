import { describe, it, expect } from 'vitest';
import { WheelSteps } from './wheelSteps';

describe('WheelSteps', () => {
  it('turns one Windows notch (100px) into one step, not a hundred', () => {
    expect(new WheelSteps().push(0, 100)).toEqual({ dx: 0, dy: 1 });
  });

  it('adds up small touchpad deltas until they make a step', () => {
    const w = new WheelSteps();
    expect(w.push(0, 30)).toBeNull();
    expect(w.push(0, 30)).toBeNull();
    expect(w.push(0, 30)).toEqual({ dx: 0, dy: 1 });
  });

  it('counts three lines as a step when the browser reports lines', () => {
    expect(new WheelSteps().push(0, -3, 1)).toEqual({ dx: 0, dy: -1 });
  });

  it('forgets the leftover when the direction flips', () => {
    const w = new WheelSteps();
    expect(w.push(0, 60)).toBeNull();
    expect(w.push(0, -60)).toBeNull();
    expect(w.push(0, -30)).toEqual({ dx: 0, dy: -1 });
  });

  it('scrolls sideways too', () => {
    expect(new WheelSteps().push(-170, 0)).toEqual({ dx: -2, dy: 0 });
  });
});
