import { describe, it, expect } from 'vitest';
import { toToolbarPosition, sessionFlexDirection, isVerticalToolbar, TOOLBAR_POSITIONS } from './toolbarPosition';

describe('toToolbarPosition', () => {
  it('keeps the four known edges', () => {
    for (const p of TOOLBAR_POSITIONS) expect(toToolbarPosition(p)).toBe(p);
  });

  it('reads an empty, missing or unknown value as the top, where the toolbar always was', () => {
    for (const v of ['', undefined, null, 'middle', 'Left', 1]) {
      expect(toToolbarPosition(v)).toBe('top');
    }
  });
});

describe('sessionFlexDirection', () => {
  it('puts the toolbar on the chosen edge while it stays first in the DOM', () => {
    expect(sessionFlexDirection('top')).toBe('column');
    expect(sessionFlexDirection('bottom')).toBe('column-reverse');
    expect(sessionFlexDirection('left')).toBe('row');
    expect(sessionFlexDirection('right')).toBe('row-reverse');
  });

  it('treats only the sides as vertical', () => {
    expect(TOOLBAR_POSITIONS.filter(isVerticalToolbar)).toEqual(['left', 'right']);
  });
});
