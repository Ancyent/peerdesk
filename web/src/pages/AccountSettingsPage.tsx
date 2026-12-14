import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Group, InlineError, Input, Row, useNotify } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api } from '../api/client';
import { localizeError } from '../api/errors';
import { useMachinesData } from '../machines/MachinesContext';
import { MAX_INACTIVE_AFTER_DAYS, MIN_INACTIVE_AFTER_DAYS } from '../machines/lifecycle';
import { PageHeader } from '../components/PageHeader';

/** Account-wide settings (admin only). Personal settings live under the
 *  user's name ("My settings"). */
export function AccountSettingsPage() {
  const { t } = useTranslation(['settings', 'common']);
  const { accessToken } = useAuth();
  const { refresh } = useMachinesData();
  const { notify } = useNotify();
  const [saved, setSaved] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const daysField = useId();

  useEffect(() => {
    if (!accessToken) return;
    api.accountSettings.get(accessToken)
      .then(s => { setSaved(s.inactive_after_days); setDraft(String(s.inactive_after_days)); })
      .catch(e => notify.error(t('common:error'), { detail: localizeError(e) }));
  }, [accessToken]);

  const save = async () => {
    if (!accessToken) return;
    const days = Number(draft);
    if (!Number.isInteger(days) || days < MIN_INACTIVE_AFTER_DAYS || days > MAX_INACTIVE_AFTER_DAYS) {
      setError(t('settings:account.inactive.invalid', { min: MIN_INACTIVE_AFTER_DAYS, max: MAX_INACTIVE_AFTER_DAYS }));
      return;
    }
    setBusy(true);
    try {
      const out = await api.accountSettings.update(accessToken, { inactive_after_days: days });
      setSaved(out.inactive_after_days);
      setDraft(String(out.inactive_after_days));
      setError('');
      notify.success(t('settings:account.saved'));
      // The lists go by it.
      void refresh();
    } catch (e) {
      setError(localizeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-pd-page>
      <PageHeader title={t('settings:account.title')} />
      <Group title={t('settings:account.inactive.title')}>
        <Row label={<label htmlFor={daysField}>{t('settings:account.inactive.label')}</label>} note={t('settings:account.inactive.help')}>
          <div>
            <Input
              id={daysField}
              type="number"
              value={draft} disabled={busy || saved === null} error={Boolean(error)}
              onChange={v => { setDraft(v); setError(''); }}
              onKeyDown={e => { if (e.key === 'Enter') void save(); }}
              style={{ width: 100 }}
            />
          </div>
          <Button variant="primary" onClick={() => void save()} disabled={busy || saved === null || draft === String(saved)}>
            {t('settings:account.save')}
          </Button>
        </Row>
        {error && <div style={{ padding: '10px 16px' }}><InlineError size={13}>{error}</InlineError></div>}
      </Group>
    </div>
  );
}
