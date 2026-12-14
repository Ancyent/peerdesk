const UNIT_MINUTES: Record<string, number> = { m: 1, h: 60, d: 1440, w: 10080 };

/** How often a machine looks for updates, as the server takes it: a number
 *  and m, h, d or w, from 5 minutes to 90 days. Null when it is not that. */
export function normalizeInterval(raw: string): string | null {
  const v = raw.trim().toLowerCase();
  const m = /^(\d+)([mhdw])$/.exec(v);
  if (!m) return null;
  const minutes = parseInt(m[1], 10) * UNIT_MINUTES[m[2]];
  return minutes >= 5 && minutes <= 90 * 1440 ? v : null;
}
