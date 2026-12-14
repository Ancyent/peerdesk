import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, Toggle } from '@pd/ui';
import { formatPeerId } from '@pd/viewer';
import { MachineEdit, MachineFacts, MachineOptions, MachineState, type MachineRow } from '@pd/machines';
import { useMachineList } from '../machines/MachinesContext';
import type { SessionStart } from '../types';

interface Props {
  row: MachineRow;
  stale: boolean;
  /** Its session is running behind this. */
  open: boolean;
  onConnect: (start?: SessionStart) => void;
  onClose: () => void;
}

/** One machine, from the bottom of the screen: its password when the account
 *  has none, and what is known about it. */
export function MachineSheet({ row, stale, open, onConnect, onClose }: Props) {
  const { t, i18n } = useTranslation(['home', 'viewer']);
  const account = useMachineList();
  const machine = account.machines.find(m => m.peer_id === row.peerId);
  const titleId = useId();
  const fieldId = useId();
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const offline = row.online === false && !stale && !open;
  const asks = !open && !offline && !machine?.has_saved_password;

  return (
    <Modal open onClose={onClose} labelledBy={titleId} initialFocus="dialog">
      <form
        data-pd-phone-machine
        onSubmit={e => {
          e.preventDefault();
          if (offline || (asks && !password)) return;
          onConnect(asks ? { password, remember: remember && machine !== undefined } : undefined);
        }}
      >
        <div>
          <h2 id={titleId}>{row.name ?? formatPeerId(row.peerId)}</h2>
          <MachineState t={t} language={i18n.language} row={row} stale={stale} />
        </div>
        {asks && (
          <div data-pd-sheet-field>
            <label htmlFor={fieldId}>{t('viewer:sheet.password')}</label>
            <input
              id={fieldId} type="password" value={password} autoComplete="off" enterKeyHint="go"
              placeholder={t('viewer:sheet.passwordHint')} onChange={e => setPassword(e.target.value)}
            />
            {machine && (
              <div data-pd-phone-remember>
                <span>{t('viewer:sheet.remember')}<small>{t('viewer:sheet.rememberNote')}</small></span>
                <Toggle label={t('viewer:sheet.remember')} value={remember} onChange={setRemember} />
              </div>
            )}
          </div>
        )}
        {offline
          ? <p>{t('home:phone.offline')}</p>
          : <Button type="submit" disabled={asks && !password}>{t(open ? 'home:phone.return' : 'home:connect.button')}</Button>}
        {row.name !== null && <MachineFacts t={t} row={row} latest={account.latest} />}
        {machine && <MachineOptions t={t} machine={machine} actions={account} />}
      </form>
      {/* Apart from the form above: it is one of its own. */}
      {machine && <div data-pd-phone-edit><MachineEdit t={t} machine={machine} actions={account} /></div>}
    </Modal>
  );
}
