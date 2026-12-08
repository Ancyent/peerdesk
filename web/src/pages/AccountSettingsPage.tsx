import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Input, useNotify } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api } from '../api/client';
import { localizeError } from '../api/errors';
import { MAX_INACTIVE_AFTER_DAYS, MIN_INACTIVE_AFTER_DAYS } from '../machines/lifecycle';
import { PageHeader } from '../components/PageHeader';

/** Account-wide settings (admin only). Personal settings live under the
 *  user's name ("My settings"). */
export function AccountSettingsPage() {
  const { t } = useTranslation(['settings', 'common']);
  const { accessToken } = useAuth();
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
    } catch (e) {
      setError(localizeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ padding: '24px', maxWidth: 500, minHeight: '100%' }}>
      <PageHeader title={t('settings:account.title')} />
      <div style={{ border: '1px solid var(--border-dim)', borderRadius: 10, padding: 20, marginBottom: 16, background: 'var(--bg-surface)' }}>
        <h3 style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>{t('settings:account.inactive.title')}</h3>
        <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--text-3)' }}>{t('settings:account.inactive.help')}</p>
        <label htmlFor={daysField} style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 6 }}>{t('settings:account.inactive.label')}</label>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <Input
            id={daysField}
            type="number"
            value={draft} disabled={busy || saved === null} error={Boolean(error)}
            onChange={v => { setDraft(v); setError(''); }}
            onKeyDown={e => { if (e.key === 'Enter') void save(); }}
            style={{ width: 100 }}
          />
          <Button variant="primary" onClick={() => void save()} disabled={busy || saved === null || draft === String(saved)}>
            {t('settings:account.save')}
          </Button>
        </div>
        <InlineError size={11}>{error}</InlineError>
      </div>
    </div>
  );
}
