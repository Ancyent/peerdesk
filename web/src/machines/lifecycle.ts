// Which tab a machine belongs to. Same rule as server/api/machine_lifecycle.py,
// which applies it again when "Delete all" runs.

export const DEFAULT_INACTIVE_AFTER_DAYS = 30;
export const MIN_INACTIVE_AFTER_DAYS = 1;
export const MAX_INACTIVE_AFTER_DAYS = 365;

export type MachineCategory = 'active' | 'inactive' | 'uninstalled';

interface LifecycleFields {
  is_online: boolean;
  approval_status: string;
  uninstalled_at?: string | null;
  last_seen_at: string | null;
  created_at: string;
}

const DAY_MS = 86_400_000;

// The server stores UTC; a timestamp without an offset is UTC, not local time.
function parseUtc(s: string): number {
  return Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(s) ? s : `${s}Z`);
}

export function machineCategory(m: LifecycleFields, inactiveAfterDays: number, now = Date.now()): MachineCategory {
  if (m.is_online || m.approval_status === 'pending') return 'active';
  if (m.uninstalled_at) return 'uninstalled';
  const seen = m.last_seen_at ?? m.created_at;
  if (seen && now - parseUtc(seen) > inactiveAfterDays * DAY_MS) return 'inactive';
  return 'active';
}
