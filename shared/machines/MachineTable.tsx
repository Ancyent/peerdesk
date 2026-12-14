import type { ReactNode } from 'react';
import { Button, LinkButton } from '../ui/Button';
import { formatPeerId } from '../viewer/peerId';
import type { T } from '../viewer/t';
import { HIDDEN_TEXT } from './homeStyles';
import { Icon } from './Icon';
import type { MachineRow } from './list';
import { MachineState } from './MachineState';
import { AgentVersion } from './version';

interface Props {
  t: T;
  language: string;
  rows: MachineRow[];
  /** The server is not answering, so states shown are old news. */
  stale: boolean;
  /** The newest PeerDesk there is, once known. */
  latest?: string | null;
  selectedId: string | null;
  onSelect: (peerId: string) => void;
  onConnect: (peerId: string) => void;
  /** Where a session with it lives, so a browser can open it in a tab. */
  hrefFor?: (peerId: string) => string;
  /** Instead of Connect, for a machine to decide about; undefined leaves it. */
  action?: (row: MachineRow) => ReactNode | undefined;
  /** How wide that is. */
  actionWidth?: number;
}

export function MachineTable({ t, language, rows, stale, latest = null, selectedId, onSelect, onConnect, hrefFor, action, actionWidth = 112 }: Props) {
  // Bare IDs have no state to show; a column of nothing only raises questions.
  const showState = rows.some(r => r.online !== null);
  const showVersion = rows.some(r => r.version);
  const connect = (r: MachineRow, label: string) => {
    if (!stale && r.online === false) return null;
    const look = {
      variant: 'secondary' as const, 'aria-label': t('home:list.connectTo', { name: label }),
      onClick: () => onConnect(r.peerId), style: { padding: '8px 13px', fontSize: 13 }, children: t('home:connect.button'),
    };
    return hrefFor ? <LinkButton href={hrefFor(r.peerId)} {...look} /> : <Button {...look} />;
  };
  return (
    <table data-pd-table>
      <thead>
        <tr>
          <th scope="col">{t('home:list.machine')}</th>
          <th scope="col" data-pd-optional style={{ width: '18%' }}>{t('home:list.place')}</th>
          <th scope="col" data-pd-optional style={{ width: 82 }}>{t('home:list.system')}</th>
          {showVersion && <th scope="col" data-pd-optional style={{ width: 104 }}>{t('home:list.version')}</th>}
          {showState && <th scope="col" data-pd-state>{t('home:list.state')}</th>}
          <th scope="col" data-pd-action style={{ width: actionWidth }}><span style={HIDDEN_TEXT}>{t('home:list.action')}</span></th>
        </tr>
      </thead>
      <tbody>
        {rows.map(r => {
          const id = formatPeerId(r.peerId);
          const custom = action?.(r);
          return (
            // The hook is published: a theme can style a machine by it.
            <tr key={r.peerId} data-pd-machine data-offline={r.online === false ? '1' : undefined}>
              <th scope="row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span data-pd-row-icon><Icon name="screen" size={21} /></span>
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
                <MachineState t={t} language={language} row={r} stale={stale} small />
              </th>
              <td data-pd-optional>{r.place}{r.group && <small>{r.group}</small>}</td>
              <td data-pd-optional>{r.os}</td>
              {showVersion && <td data-pd-optional>{r.version && <AgentVersion t={t} version={r.version} latest={latest} />}</td>}
              {showState && <td data-pd-state><MachineState t={t} language={language} row={r} stale={stale} /></td>}
              <td style={{ textAlign: 'right', paddingRight: 0 }}>{custom !== undefined ? custom : connect(r, r.name ?? id)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
