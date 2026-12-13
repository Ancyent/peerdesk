import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { formatPeerId, type MachineRow } from '../../machines/list';
import { Icon } from './Icon';
import { MachineState } from './MachineState';

interface Props {
  row: MachineRow;
  stale: boolean;
  onConnect: (peerId: string) => void;
  onClose: () => void;
}

export function MachineDetails({ row, stale, onConnect, onClose }: Props) {
  const { t } = useTranslation(['home', 'common']);
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);

  // Opened from a row: take the focus there, so the keyboard continues here.
  useEffect(() => { ref.current?.focus(); }, [row.peerId]);

  const offline = row.online === false && !stale;

  const facts: Array<[string, string | null]> = [
    [t('home:details.id'), formatPeerId(row.peerId)],
    [t('home:list.place'), row.place],
    [t('home:list.system'), row.os],
    [t('home:details.version'), row.version],
  ];

  return (
    <aside
      ref={ref} data-pd-details aria-labelledby={titleId} tabIndex={-1}
      onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0, paddingTop: 4 }}>
          <h2 id={titleId} style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-1)', overflowWrap: 'anywhere' }}>{row.name}</h2>
          <MachineState row={row} stale={stale} />
        </div>
        <Button variant="icon" onClick={onClose} title={t('common:close')} aria-label={t('common:close')}><Icon name="close" size={16} /></Button>
      </div>
      <Button onClick={() => onConnect(row.peerId)} disabled={offline} style={{ padding: '11px 16px' }}>
        {t('home:connect.button')}
      </Button>
      {offline && <p style={{ marginTop: -8, color: 'var(--text-2)' }}>{t('home:connect.matchOffline')}</p>}
      <dl>
        {facts.map(([label, value]) => value && (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
    </aside>
  );
}
