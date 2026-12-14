import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/useAuth';

// Renders only when the user holds more than one membership — a
// single-account user should never learn this feature exists.
export function AccountSwitcher() {
  const { t } = useTranslation('nav');
  const { accounts, activeAccountId, switchAccount } = useAuth();

  if (accounts.length <= 1) return null;

  return (
    <select
      data-pd-select aria-label={t('nav:switchAccount')}
      value={activeAccountId ?? ''}
      onChange={e => { void switchAccount(e.target.value); }}
    >
      {accounts.map(a => (
        <option key={a.account_id} value={a.account_id}>{a.name}</option>
      ))}
    </select>
  );
}
