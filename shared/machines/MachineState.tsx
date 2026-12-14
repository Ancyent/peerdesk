import { formatAgo } from '../viewer/ago';
import type { T } from '../viewer/t';
import type { MachineRow } from './list';

/** Online, or when it was last seen. Shape as well as colour tells the two
 *  apart: a full dot and a ring. Nothing is claimed for a machine nobody
 *  reported on, or while the server does not answer. */
export function MachineState({ t, language, row, stale, small }: {
  t: T; language: string; row: MachineRow; stale: boolean;
  /** Under the name, where the screen has no room for a column. */
  small?: boolean;
}) {
  if (row.online === null) return null;
  const online = row.online && !stale;
  const text = online
    ? t('home:state.online')
    : stale
      ? t('home:state.unknown')
      : row.lastSeenAt
        ? t('home:state.seen', { when: formatAgo(row.lastSeenAt, language) })
        : t('home:state.offline');
  return (
    <span data-pd-state-small={small || undefined} style={{ display: small ? undefined : 'inline-flex', alignItems: 'center', gap: 7, fontSize: small ? 12 : undefined, color: online ? 'var(--text-1)' : 'var(--text-3)' }}>
      <span
        aria-hidden
        style={{
          flex: 'none', width: 8, height: 8, borderRadius: '50%',
          background: online ? 'var(--green)' : 'transparent',
          boxShadow: online ? 'none' : 'inset 0 0 0 1.5px var(--text-3)',
        }}
      />
      {text}
    </span>
  );
}
