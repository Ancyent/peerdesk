import { describe, it, expect } from 'vitest';
import { toToolbarPosition, statsCornerFor, TOOLBAR_POSITIONS, DEFAULT_TOOLBAR_POSITION } from './toolbarPosition';

describe('toToolbarPosition', () => {
  it('keeps the four known edges', () => {
    for (const p of TOOLBAR_POSITIONS) expect(toToolbarPosition(p)).toBe(p);
  });

  it('reads null, undefined and junk as the default left edge', () => {
    expect(DEFAULT_TOOLBAR_POSITION).toBe('left');
    for (const v of [null, undefined, '', 'middle', 'TOP', 3]) {
      expect(toToolbarPosition(v)).toBe('left');
    }
  });
});

describe('statsCornerFor', () => {
  it('never puts the stats overlay in a corner the toolbar starts in', () => {
    expect(statsCornerFor('left')).toBe('top-right');
    expect(statsCornerFor('right')).toBe('top-left');
    expect(statsCornerFor('top')).toBe('bottom-left');
    expect(statsCornerFor('bottom')).toBe('top-left');
  });
});
