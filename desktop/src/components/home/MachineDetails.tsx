import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useNotify } from '@pd/ui';
import { formatPeerId } from '@pd/viewer';
import { type ApiMachine, type MachineRow } from '../../machines/list';
import { useMachineList } from '../../machines/MachinesContext';
import { Toggle } from '../Toggle';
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
  const { machines } = useMachineList();
  const titleId = useId();
  const ref = useRef<HTMLElement>(null);

  // Opened from a row: take the focus there, so the keyboard continues here.
  useEffect(() => { ref.current?.focus(); }, [row.peerId]);

  const offline = row.online === false && !stale;
  const machine = machines.find(m => m.peer_id === row.peerId);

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
      <MachineFacts row={row} />
      {/* Keyed: a request for one machine must not show on the next one. */}
      {machine && <MachineOptions key={machine.id} machine={machine} />}
    </aside>
  );
}

export function MachineFacts({ row }: { row: MachineRow }) {
  const { t } = useTranslation('home');
  const facts: Array<[string, string | null]> = [
    [t('home:details.id'), formatPeerId(row.peerId)],
    [t('home:list.place'), row.place],
    [t('home:list.system'), row.os],
    [t('home:details.version'), row.version],
  ];
  return (
    <dl>
      {facts.map(([label, value]) => value && (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

export function MachineOptions({ machine }: { machine: ApiMachine }) {
  const { t } = useTranslation('home');
  const { notify } = useNotify();
  const { isAdmin, forgetPassword, setAutoUpdate } = useMachineList();
  const [forgetting, setForgetting] = useState(false);
  // What was just asked for, until the server agrees or refuses.
  const [asked, setAsked] = useState<boolean | null>(null);
  const autoUpdate = asked ?? machine.auto_update;

  const forget = async () => {
    setForgetting(true);
    try { await forgetPassword(machine.id); } catch { notify.error(t('home:details.forgetFailed')); }
    setForgetting(false);
  };
  const toggle = async (on: boolean) => {
    setAsked(on);
    try { await setAutoUpdate(machine.id, on); } catch { notify.error(t('home:details.autoUpdateFailed')); }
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
