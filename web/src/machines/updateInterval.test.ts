import { describe, expect, it } from 'vitest';
import { normalizeInterval } from './updateInterval';

describe('normalizeInterval', () => {
  it('takes a number with a unit, from 5 minutes to 90 days', () => {
    expect(normalizeInterval(' 24H ')).toBe('24h');
    expect(normalizeInterval('5m')).toBe('5m');
    expect(normalizeInterval('90d')).toBe('90d');
    expect(normalizeInterval('12w')).toBe('12w');
    for (const bad of ['', '24', 'h', '4m', '91d', '13w', '1.5h', '2 h']) expect(normalizeInterval(bad), bad).toBeNull();
  });
});
