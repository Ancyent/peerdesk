import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { MachineDetails, MachineTable, ServerDown, focusIsLost, useHomeStyles, type MachineRow } from '@pd/machines';
import { formatDate } from '../i18n/format';
import { pathFor } from '../routing/paths';
import { standing } from './lists';
import { useMachinesData } from './MachinesContext';
import { UpdateInterval } from './UpdateInterval';
import { useMachineActions } from './useMachineActions';

const SMALL = { padding: '8px 13px', fontSize: 13 } as const;

interface Props {
  /** Above the list. */
  header: ReactNode;
  /** The list's name, and what stands beside it. */
  title?: ReactNode;
  rows: MachineRow[];
  /** Instead of the table when there are no rows. */
  empty: ReactNode;
  onConnect: (peerId: string) => void;
  /** This is the list to clear away machines that have been gone for long.
   *  Elsewhere they are only offline. */
  clearing?: boolean;
}

/** A list of machines with the details of the one picked beside it. What can
 *  be done with a machine follows from the machine, not from the list. */
export function MachineBrowser({ header, title, rows, empty, onConnect, clearing = false }: Props) {
  useHomeStyles();
  const { t, i18n } = useTranslation(['machines', 'home', 'common']);
  const { machines, status, sorted, inactiveAfterDays, latest, refresh } = useMachinesData();
  const actions = useMachineActions();
  const { isAdmin } = actions;
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const byPeer = useMemo(() => new Map(machines.map(m => [m.peer_id, m])), [machines]);
  const stale = status === 'error';
  // Looked for among all of them: one that was just approved stays open.
  const selected = [...sorted.usable, ...Object.values(sorted.todo).flat()].find(r => r.peerId === selectedId && r.name !== null);
  const machine = selected && byPeer.get(selected.peerId);
  // Gone: it must not open by itself should it ever come back.
  if (selectedId && !selected && status === 'ready') setSelectedId(null);

  // Whatever had the focus may leave with its row or with the details. It then
  // goes to the row they belonged to, or to the first thing in the list.
  const ref = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<Element | null>(null);
  const openId = selected?.peerId ?? null;
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    if (openId) lastOpen.current = openId;
    if (!lastFocus.current || lastFocus.current.isConnected) return;
    lastFocus.current = null;
    if (!focusIsLost()) return;
    const main = ref.current?.querySelector<HTMLElement>('[data-pd-home-main]');
    (main?.querySelector<HTMLElement>(`[data-pd-row-name][data-peer="${lastOpen.current}"]`)
      ?? main?.querySelector<HTMLElement>('input, button:not(:disabled), a[href]') ?? main)?.focus();
  });

  /** What to do about a machine nobody can connect to; undefined for others. */
  const decide = (peerId: string, wide: boolean): ReactNode | undefined => {
    const m = byPeer.get(peerId);
    const is = m && standing(m, inactiveAfterDays);
    // One that has been away for long can be connected to once it is back.
    if (!m || is === 'usable' || (is === 'inactive' && (wide || !isAdmin || !clearing))) return undefined;
    if (!isAdmin) return wide ? <p style={{ color: 'var(--text-2)' }}>{t(`machines:standing.${is}`)}</p> : null;
    const button = (label: string, run: () => Promise<void>, tone?: 'strong') => (
      <Button variant={tone ? 'primary' : 'secondary'} aria-label={wide ? undefined : `${label}: ${m.name}`} onClick={() => { void run(); }} style={SMALL}>{label}</Button>
    );
    return (
      <>
        {wide && <p style={{ color: 'var(--text-2)' }}>{t(`machines:standing.${is}`)}</p>}
        <span style={{ display: 'flex', flexWrap: 'wrap', justifyContent: wide ? 'flex-start' : 'flex-end', gap: 6 }}>
          {(is === 'pending' || is === 'rejected') && button(t('machines:actions.approve'), () => actions.approve(m), is === 'pending' ? 'strong' : undefined)}
          {is === 'pending' && button(t('machines:actions.deny'), () => actions.deny(m))}
          {is !== 'pending' && button(t('machines:actions.remove'), () => actions.remove(m))}
        </span>
      </>
    );
  };
  const two = isAdmin && rows.some(r => { const m = byPeer.get(r.peerId); return m && ['pending', 'rejected'].includes(standing(m, inactiveAfterDays)); });

  return (
    <div ref={ref} onFocus={e => { lastFocus.current = e.target; }} data-pd-home data-details={selected ? '' : undefined}>
      <div data-pd-home-main tabIndex={-1} style={{ outline: 'none' }}>
        <div data-pd-home-body>
          {header}
          {stale && <ServerDown t={t} onRetry={() => { void refresh(); }} />}
          <section>
            {title && <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', marginBottom: 6 }}>{title}</div>}
            {rows.length > 0 ? (
              <MachineTable
                t={t} language={i18n.language} rows={rows} stale={stale} latest={latest}
                selectedId={selected?.peerId ?? null} onSelect={setSelectedId} onConnect={onConnect}
                hrefFor={id => pathFor('viewer', byPeer.get(id)?.id ?? id)}
                action={r => decide(r.peerId, false)} actionWidth={two ? 190 : 124}
              />
            ) : empty}
          </section>
        </div>
      </div>

      {selected && (
        <MachineDetails
          t={t} language={i18n.language} row={selected} stale={stale} latest={latest} machine={machine} actions={actions}
          onConnect={onConnect} onClose={() => setSelectedId(null)}
          facts={machine && [[t('machines:details.added'), formatDate(machine.created_at)]]} lead={decide(selected.peerId, true)}
        >
          {machine && isAdmin && ['usable', 'inactive'].includes(standing(machine, inactiveAfterDays)) && (
            <>
              <UpdateInterval key={machine.id} machine={machine} onSave={v => actions.setInterval(machine.id, v)} />
              <div>
                <Button variant="secondary" onClick={() => { void actions.remove(machine); }} style={{ ...SMALL, color: 'var(--red)' }}>{t('machines:details.delete')}</Button>
              </div>
            </>
          )}
        </MachineDetails>
      )}
    </div>
  );
}
