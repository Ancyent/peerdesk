import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { formatPeerId, type MachineRow } from '../../machines/list';
import { HIDDEN_TEXT } from './homeStyles';
import { Icon } from './Icon';
import { MachineState } from './MachineState';

interface Props {
  rows: MachineRow[];
  /** The server is not answering, so states shown are old news. */
  stale: boolean;
  selectedId: string | null;
  onSelect: (peerId: string) => void;
  onConnect: (peerId: string) => void;
}

export function MachineTable({ rows, stale, selectedId, onSelect, onConnect }: Props) {
  const { t } = useTranslation('home');
  // Bare IDs have no state to show; a column of nothing only raises questions.
  const showState = rows.some(r => r.online !== null);
  return (
    <table data-pd-table>
      <thead>
        <tr>
          <th scope="col">{t('home:list.machine')}</th>
          <th scope="col" data-pd-optional style={{ width: '20%' }}>{t('home:list.place')}</th>
          <th scope="col" data-pd-optional style={{ width: '18%' }}>{t('home:list.system')}</th>
          {showState && <th scope="col" style={{ width: 150 }}>{t('home:list.state')}</th>}
          <th scope="col" style={{ width: 112 }}><span style={HIDDEN_TEXT}>{t('home:list.action')}</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => {
          const id = formatPeerId(r.peerId);
          const label = r.name ?? id;
          return (
            <tr key={r.peerId}>
              <th scope="row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{ display: 'flex', color: 'var(--text-3)' }}><Icon name="screen" size={21} /></span>
                  {r.name === null ? (
                    // Only an ID: there is nothing more to show about it.
                    <span style={{ fontWeight: 600, color: 'var(--text-1)', fontVariantNumeric: 'tabular-nums' }}>{id}</span>
                  ) : (
                    <button type="button" data-pd-row-name data-peer={r.peerId} aria-expanded={selectedId === r.peerId} title={r.name} onClick={() => onSelect(r.peerId)}>
                      <span style={{ fontWeight: 600 }}>{r.name}</span>
                      <span style={{ fontSize: 12, color: 'var(--text-3)', fontVariantNumeric: 'tabular-nums' }}>{id}</span>
                    </button>
                  )}
                </div>
              </th>
              <td data-pd-optional>{r.place}</td>
              <td data-pd-optional>{r.os}</td>
              {showState && <td><MachineState row={r} stale={stale} /></td>}
              <td style={{ textAlign: 'right', paddingRight: 0 }}>
                {r.online !== false && (
                  <Button
                    variant="secondary" aria-label={t('home:list.connectTo', { name: label })}
                    onClick={() => onConnect(r.peerId)} style={{ padding: '8px 13px', fontSize: 13 }}
                  >
                    {t('home:connect.button')}
                  </Button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
