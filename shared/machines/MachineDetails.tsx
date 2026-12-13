import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useNotify } from '../ui/NotifyProvider';
import { Button } from '../ui/Button';
import { Toggle } from '../ui/Toggle';
import { formatPeerId } from '../viewer/peerId';
import type { T } from '../viewer/t';
import { Icon } from './Icon';
import type { ApiMachine, MachineRow } from './list';
import { focusIsLost } from './focus';
import { MachineState } from './MachineState';

/** What can be changed about a machine from its details. */
export interface MachineActions {
  isAdmin: boolean;
  forgetPassword: (machineId: string) => Promise<unknown>;
  setAutoUpdate: (machineId: string, on: boolean) => Promise<unknown>;
}

interface Props {
  t: T;
  language: string;
  row: MachineRow;
  /** The account's record of it; absent for a bare ID. */
  machine?: ApiMachine;
  actions: MachineActions;
  stale: boolean;
  onConnect: (peerId: string) => void;
  onClose: () => void;
  /** Instead of Connect, for a machine that cannot be connected to. */
  lead?: ReactNode;
  /** What else there is to know about it: names and values. */
  facts?: Array<[string, string]>;
  /** What else one app offers for it. */
  children?: ReactNode;
}

export function MachineDetails({ t, language, row, machine, actions, stale, onConnect, onClose, lead, facts, children }: Props) {
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);

  // Opened from a row: take the focus there, so the keyboard continues here.
  useEffect(() => { ref.current?.focus(); }, [row.peerId]);
  // A button that did its work and is gone leaves the focus nowhere, and the
  // keyboard outside this panel.
  const lastFocus = useRef<Element | null>(null);
  useEffect(() => {
    if (!lastFocus.current || lastFocus.current.isConnected) return;
    lastFocus.current = null;
    if (focusIsLost()) ref.current?.focus();
  });

  const offline = row.online === false && !stale;

  return (
    <aside
      ref={ref} data-pd-details aria-labelledby={titleId} tabIndex={-1}
      onFocus={e => { lastFocus.current = e.target; }}
      onKeyDown={e => { if (e.key === 'Escape') onClose(); }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0, paddingTop: 4 }}>
          <h2 id={titleId} style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-1)', overflowWrap: 'anywhere' }}>{row.name}</h2>
          <MachineState t={t} language={language} row={row} stale={stale} />
        </div>
        <Button variant="icon" onClick={onClose} title={t('common:close')} aria-label={t('common:close')}><Icon name="close" size={16} /></Button>
      </div>
      {lead ?? (
        <>
          <Button onClick={() => onConnect(row.peerId)} disabled={offline} style={{ padding: '11px 16px' }}>
            {t('home:connect.button')}
          </Button>
          {offline && <p style={{ marginTop: -8, color: 'var(--text-2)' }}>{t('home:connect.matchOffline')}</p>}
        </>
      )}
      <MachineFacts t={t} row={row} more={facts} />
      {/* Keyed: a request for one machine must not show on the next one. */}
      {machine && !lead && <MachineOptions key={machine.id} t={t} machine={machine} actions={actions} />}
      {children}
    </aside>
  );
}

export function MachineFacts({ t, row, more = [] }: { t: T; row: MachineRow; more?: Array<[string, string]> }) {
  const facts: Array<[string, string | null]> = [
    [t('home:details.id'), formatPeerId(row.peerId)],
    [t('home:list.place'), row.place],
    [t('home:list.system'), row.os],
    [t('home:details.version'), row.version],
    ...more,
  ];
  return (
    <dl>
      {facts.map(([label, value]) => value && (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

export function MachineOptions({ t, machine, actions }: { t: T; machine: ApiMachine; actions: MachineActions }) {
  const { notify } = useNotify();
  const { isAdmin } = actions;
  const [forgetting, setForgetting] = useState(false);
  // What was just asked for, until the server agrees or refuses.
  const [asked, setAsked] = useState<boolean | null>(null);
  const autoUpdate = asked ?? machine.auto_update;

  const forget = async () => {
    setForgetting(true);
    try { await actions.forgetPassword(machine.id); } catch { notify.error(t('home:details.forgetFailed')); }
    setForgetting(false);
  };
  const toggle = async (on: boolean) => {
    setAsked(on);
    try { await actions.setAutoUpdate(machine.id, on); } catch { notify.error(t('home:details.autoUpdateFailed')); }
    setAsked(null);
  };

  return (
    <div data-pd-options>
      <div>
        <span>
          <strong>{t('home:details.savedPassword')}</strong>
          {machine.has_saved_password ? t('home:details.passwordSaved') : t('home:details.passwordNone')}
        </span>
        {machine.has_saved_password && (
          <Button variant="secondary" loading={forgetting} onClick={() => { void forget(); }} style={{ padding: '7px 12px', fontSize: 13 }}>
            {t('home:details.forget')}
          </Button>
        )}
      </div>
      {autoUpdate !== undefined && (
        <div>
          <span>
            <strong>{t('home:details.autoUpdate')}</strong>
            {!isAdmin && (autoUpdate ? t('home:details.autoUpdateOn') : t('home:details.autoUpdateOff'))}
          </span>
          {isAdmin && (
            <Toggle label={t('home:details.autoUpdate')} value={autoUpdate} disabled={asked !== null} onChange={on => { void toggle(on); }} />
          )}
        </div>
      )}
    </div>
  );
}
