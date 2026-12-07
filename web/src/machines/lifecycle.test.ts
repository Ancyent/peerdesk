import { describe, it, expect } from 'vitest';
import { machineCategory, DEFAULT_INACTIVE_AFTER_DAYS } from './lifecycle';

// Mirrors server/api/tests/test_machine_lifecycle.py: same rule on both sides.
const NOW = Date.parse('2026-12-07T12:00:00Z');
const DAY = 86_400_000;
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const m = (over: Partial<Parameters<typeof machineCategory>[0]> = {}) => ({
  is_online: false,
  approval_status: 'approved',
  uninstalled_at: null,
  last_seen_at: iso(DAY),
  created_at: iso(400 * DAY),
  ...over,
});

describe('machineCategory', () => {
  it('defaults to 30 days', () => expect(DEFAULT_INACTIVE_AFTER_DAYS).toBe(30));
  it('uninstalled', () => expect(machineCategory(m({ uninstalled_at: iso(0) }), 30, NOW)).toBe('uninstalled'));
  it('offline 31 days is inactive at 30', () =>
    expect(machineCategory(m({ last_seen_at: iso(31 * DAY) }), 30, NOW)).toBe('inactive'));
  it('offline 29 days is active at 30', () =>
    expect(machineCategory(m({ last_seen_at: iso(29 * DAY) }), 30, NOW)).toBe('active'));
  it('a never-seen machine uses its creation date', () => {
    expect(machineCategory(m({ last_seen_at: null, created_at: iso(31 * DAY) }), 30, NOW)).toBe('inactive');
    expect(machineCategory(m({ last_seen_at: null, created_at: iso(2 * DAY) }), 30, NOW)).toBe('active');
  });
  it('an online machine is always active', () => {
    expect(machineCategory(m({ is_online: true, uninstalled_at: iso(0) }), 30, NOW)).toBe('active');
    expect(machineCategory(m({ is_online: true, last_seen_at: iso(90 * DAY) }), 30, NOW)).toBe('active');
  });
  it('a pending machine is never cleaned up', () =>
    expect(machineCategory(m({ approval_status: 'pending', uninstalled_at: iso(0) }), 30, NOW)).toBe('active'));
});
