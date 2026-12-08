import { describe, it, expect } from 'vitest';
import { cornerStyle } from './corner';

describe('cornerStyle', () => {
  it('insets the overlay 8px from both edges of its corner', () => {
    expect(cornerStyle('bottom-right')).toEqual({ bottom: 8, right: 8 });
    expect(cornerStyle('top-left')).toEqual({ top: 8, left: 8 });
    expect(cornerStyle('top-right')).toEqual({ top: 8, right: 8 });
    expect(cornerStyle('bottom-left')).toEqual({ bottom: 8, left: 8 });
  });
});
