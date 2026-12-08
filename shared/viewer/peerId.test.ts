import { describe, it, expect } from 'vitest';
import { formatPeerId } from './peerId';

describe('formatPeerId', () => {
  it('groups a nine-digit ID in threes', () => {
    expect(formatPeerId('123456789')).toBe('123·456·789');
  });

  it('leaves anything else alone', () => {
    expect(formatPeerId('')).toBe('');
    expect(formatPeerId('12345')).toBe('12345');
    expect(formatPeerId('1234567890')).toBe('1234567890');
    expect(formatPeerId('123 456 789')).toBe('123 456 789');
  });
});
