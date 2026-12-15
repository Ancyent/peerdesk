import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Group, InlineError, Row, useNotify, useSegmentedStyles } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api } from '../api/client';
import { localizeError } from '../api/errors';
import { useMachinesData } from '../machines/MachinesContext';
import { PageHeader } from '../components/PageHeader';

/** What the threshold is picked from: no number to type. */
export const INACTIVE_DAY_CHOICES = [7, 14, 30, 60, 90, 180, 365] as const;

/** Account-wide settings (admin only). Personal settings live under the
 *  user's name ("My settings"). */
export function AccountSettingsPage() {
  useSegmentedStyles();
  const { t } = useTranslation(['settings', 'common']);
  const { accessToken } = useAuth();
  const { refresh } = useMachinesData();
  const { notify } = useNotify();
  const [saved, setSaved] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!accessToken) return;
    api.accountSettings.get(accessToken)
      .then(s => setSaved(s.inactive_after_days))
      .catch(e => notify.error(t('common:error'), { detail: localizeError(e) }));
  }, [accessToken]);

  const save = async (days: number) => {
    if (!accessToken || days === saved) return;
    setBusy(true);
    try {
      const out = await api.accountSettings.update(accessToken, { inactive_after_days: days });
      setSaved(out.inactive_after_days);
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

  // A value saved before these choices existed stays in sight, picked.
  const choices = saved === null || (INACTIVE_DAY_CHOICES as readonly number[]).includes(saved)
    ? [...INACTIVE_DAY_CHOICES]
    : [...INACTIVE_DAY_CHOICES, saved].sort((a, b) => a - b);

  return (
    <div data-pd-page>
      <PageHeader title={t('settings:account.title')} />
      <Group title={t('settings:account.inactive.title')}>
        <Row label={t('settings:account.inactive.label')} note={t('settings:account.inactive.help')}>
          <div data-pd-seg role="group" aria-label={t('settings:account.inactive.label')}>
            {choices.map(days => (
              <button
                key={days} type="button" aria-pressed={days === saved}
                disabled={busy || saved === null} onClick={() => void save(days)}
              >
                {days}
              </button>
            ))}
          </div>
        </Row>
        {error && <div style={{ padding: '10px 16px' }}><InlineError size={13}>{error}</InlineError></div>}
      </Group>
    </div>
  );
}
