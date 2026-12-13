import { useTranslation } from 'react-i18next';
import { formatAgo } from '../../lib/ago';
import type { MachineRow } from '../../machines/list';

/** Online, or when it was last seen. Shape as well as colour tells the two
 *  apart: a full dot and a ring. Nothing is claimed for a machine nobody
 *  reported on, or while the server does not answer. */
export function MachineState({ row, stale }: { row: MachineRow; stale: boolean }) {
  const { t, i18n } = useTranslation('home');
  if (row.online === null) return null;
  const online = row.online && !stale;
  const text = online
    ? t('home:state.online')
    : stale
      ? t('home:state.unknown')
      : row.lastSeenAt
        ? t('home:state.seen', { when: formatAgo(row.lastSeenAt, i18n.language) })
        : t('home:state.offline');
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: online ? 'var(--text-1)' : 'var(--text-3)' }}>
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
