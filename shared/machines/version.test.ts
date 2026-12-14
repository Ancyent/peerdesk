import { describe, expect, it } from 'vitest';
import { isOlder } from './version';

describe('isOlder', () => {
  it('compares numbers, not text', () => {
    expect(isOlder('0.6.9', 'v0.6.19')).toBe(true);
    expect(isOlder('0.6.19', '0.6.9')).toBe(false);
    expect(isOlder('0.6.19', '0.6.19')).toBe(false);
    expect(isOlder('1.0.0', '0.9.9')).toBe(false);
  });
  it('says no to what it cannot read', () => {
    expect(isOlder(null, '0.6.19')).toBe(false);
    expect(isOlder('0.6.18', null)).toBe(false);
    expect(isOlder('dev', '0.6.19')).toBe(false);
  });
});
