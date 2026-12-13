import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Input } from '@pd/ui';
import { ApiError, type MachineOut } from '../api/client';
import { localizeError } from '../api/errors';
import { normalizeInterval } from './updateInterval';

/** How often the machine looks for updates. What is being typed is kept apart
 *  from what the list says, so a refresh under it changes nothing. */
export function UpdateInterval({ machine, onSave }: { machine: MachineOut; onSave: (interval: string) => Promise<void> }) {
  const { t } = useTranslation('machines');
  const id = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const units = t('machines:details.units');
  const invalid = t('machines:details.intervalInvalid', { units });
  const value = typed ?? machine.update_check_interval;
  const changed = value.trim() !== machine.update_check_interval;

  const save = async () => {
    const v = normalizeInterval(value);
    if (!v) { setError(invalid); return; }
    setBusy(true);
    try {
      await onSave(v);
      setTyped(null);
    } catch (e) {
      // 422: the server refused the interval, and says why in English only.
      setError(e instanceof ApiError && e.status === 422 ? invalid : localizeError(e));
    }
    setBusy(false);
  };

  return (
    <form
      style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: -10 }}
      onSubmit={e => { e.preventDefault(); if (changed) void save(); }}
    >
      <label htmlFor={id} style={{ fontWeight: 500, color: 'var(--text-1)' }}>{t('machines:details.interval')}</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <Input
          id={id} value={value} disabled={busy} error={Boolean(error)} autoComplete="off"
          onChange={v => { setTyped(v); setError(''); }} style={{ fontSize: 13, padding: '7px 10px' }}
        />
        <Button type="submit" variant="secondary" loading={busy} disabled={!changed} style={{ padding: '7px 12px', fontSize: 13 }}>
          {t('machines:details.save')}
        </Button>
      </div>
      {error ? <InlineError size={13}>{error}</InlineError> : <p style={{ fontSize: 12, color: 'var(--text-3)' }}>{units}</p>}
    </form>
  );
}
