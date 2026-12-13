const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000],
];

/** "2 hr. ago", "yesterday", in the app's language. Under a minute, and for a
 *  server clock slightly ahead of this one, it is "now". */
export function formatAgo(iso: string, language: string, now = Date.now()): string {
  const ms = now - new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const fmt = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  for (const [unit, size] of UNITS) {
    if (ms >= size) return fmt.format(-Math.floor(ms / size), unit);
  }
  return fmt.format(0, 'second');
}
