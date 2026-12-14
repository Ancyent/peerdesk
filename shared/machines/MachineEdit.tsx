import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../ui/Button';
import { InlineError } from '../ui/InlineError';
import { Input } from '../ui/Input';
import { useNotify } from '../ui/NotifyProvider';
import type { T } from '../viewer/t';
import type { ApiMachine } from './list';
import { placeKey, placementFor, type PickerNode, type Placement } from './placeNodes';

/** What can be edited. Name and place are the account's, for administrators;
 *  the saved password is each person's own. */
export interface MachineEditActions {
  isAdmin: boolean;
  loadPlaces: () => Promise<PickerNode[]>;
  rename: (machineId: string, name: string) => Promise<unknown>;
  place: (machineId: string, placement: Placement) => Promise<unknown>;
  savePassword: (machineId: string, password: string) => Promise<unknown>;
}

interface Props {
  t: T;
  machine: ApiMachine;
  actions: MachineEditActions;
  /** The form opened or closed: what is around it may make room. */
  onEditing?: (on: boolean) => void;
}

/** The Edit button of a machine, and the form it opens in its own place. */
export function MachineEdit({ t, machine, actions, onEditing }: Props) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  const show = (on: boolean) => { setOpen(on); onEditing?.(on); };
  const close = () => {
    show(false);
    // Once the button is back: the form had the focus and is gone.
    setTimeout(() => button.current?.querySelector('button')?.focus());
  };
  if (open) return <EditForm t={t} machine={machine} actions={actions} onClose={close} />;
  return (
    <div ref={button}>
      <Button variant="secondary" onClick={() => show(true)} style={{ padding: '8px 13px', fontSize: 13 }}>{t('home:edit.open')}</Button>
    </div>
  );
}

function EditForm({ t, machine, actions, onClose }: Props & { onClose: () => void }) {
  const { isAdmin, loadPlaces, rename, place, savePassword } = actions;
  const { notify } = useNotify();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  // Null until touched: the list is looked up again under this form.
  const [typedName, setName] = useState<string | null>(null);
  const [pickedKey, setKey] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [places, setPlaces] = useState<PickerNode[] | 'loading' | 'failed'>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { form.current?.querySelector('input')?.focus(); }, []);
  const load = useRef(loadPlaces);
  useEffect(() => {
    if (!isAdmin) return;
    let gone = false;
    load.current().then(p => { if (!gone) setPlaces(p); }, () => { if (!gone) setPlaces('failed'); });
    return () => { gone = true; };
  }, [isAdmin]);

  const name = typedName ?? machine.name;
  const nowAt = placeKey(machine) ?? '';
  const key = pickedKey ?? nowAt;
  const renamed = name.trim() !== machine.name;
  const moved = key !== nowAt;

  const save = async () => {
    if (!name.trim()) { setError(t('home:edit.nameMissing')); return; }
    setBusy(true);
    setError('');
    try {
      // One after the other: what was saved stays saved if a later one fails,
      // and saving again sends only the rest.
      if (renamed) await rename(machine.id, name.trim());
      const node = Array.isArray(places) ? places.find(p => p.key === key) : undefined;
      if (moved && (node || key === '')) await place(machine.id, node ? placementFor(node) : {});
      if (password) await savePassword(machine.id, password);
      if (renamed || moved || password) notify.success(t('home:edit.saved'));
      onClose();
    } catch {
      setError(t('home:edit.failed'));
      setBusy(false);
    }
  };

  return (
    <form
      ref={form} data-pd-edit aria-label={t('home:edit.title', { name: machine.name })}
      onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}
      onKeyDown={(e) => {
        // Leaves the form, not the details around it.
        if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
      }}
    >
      {isAdmin && (
        <>
          <div>
            <label htmlFor={`${id}-name`}>{t('home:edit.name')}</label>
            <Input id={`${id}-name`} value={name} maxLength={100} disabled={busy} autoComplete="off" onChange={setName} />
          </div>
          <div>
            <label htmlFor={`${id}-place`}>{t('home:edit.place')}</label>
            <select id={`${id}-place`} data-pd-input value={Array.isArray(places) ? key : ''} disabled={busy || !Array.isArray(places)} onChange={e => setKey(e.target.value)}>
              <option value="">{t(Array.isArray(places) ? 'home:edit.noPlace' : places === 'loading' ? 'common:loading' : 'home:edit.placesFailed')}</option>
              {Array.isArray(places) && places.map(p => <option key={p.key} value={p.key}>{p.path.join(' / ')}</option>)}
            </select>
          </div>
        </>
      )}
      <div>
        <label htmlFor={`${id}-password`}>{t('home:details.savedPassword')}</label>
        <Input
          id={`${id}-password`} type="password" value={password} disabled={busy} autoComplete="new-password" onChange={setPassword}
          placeholder={t(machine.has_saved_password ? 'home:edit.passwordKeep' : 'home:edit.passwordNew')}
        />
        <p>{t('home:edit.passwordNote')}</p>
      </div>
      <InlineError size={13}>{error}</InlineError>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button type="submit" loading={busy} style={{ padding: '8px 13px', fontSize: 13 }}>{t('common:save')}</Button>
        <Button variant="secondary" disabled={busy} onClick={onClose} style={{ padding: '8px 13px', fontSize: 13 }}>{t('home:edit.cancel')}</Button>
      </div>
    </form>
  );
}
