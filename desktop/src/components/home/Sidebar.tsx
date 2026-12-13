import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import type { Scope } from '../../machines/list';
import { Icon, type IconName } from './Icon';

export interface NavEntry { scope: Scope; label: string; count: number; icon: IconName; }

interface Props {
  /** The panel about this machine; absent where the app cannot host. */
  panel: ReactNode;
  scopes: NavEntry[];
  places: NavEntry[];
  /** Null while a search is on: then no single list is open. */
  current: Scope | null;
  onPick: (scope: Scope) => void;
  /** Name or email of the signed-in user, null when signed out. */
  userLabel: string | null;
  onSignIn: () => void;
  onSettings: () => void;
}

export function Sidebar({ panel, scopes, places, current, onPick, userLabel, onSignIn, onSettings }: Props) {
  const { t } = useTranslation(['home', 'app']);
  const item = (e: NavEntry) => (
    <button key={e.scope} type="button" data-pd-nav-item aria-current={current === e.scope || undefined} onClick={() => onPick(e.scope)}>
      <Icon name={e.icon} />
      <span title={e.label}>{e.label}</span>
      <small>{e.count}</small>
    </button>
  );
  return (
    <aside data-pd-home-side>
      {panel}
      <nav data-pd-nav-list aria-label={t('home:list.machines')}>
        {scopes.map(item)}
        {places.length > 0 && (
          <h2 style={{ padding: '14px 10px 6px', fontSize: 12, fontWeight: 600, color: 'var(--text-3)' }}>{t('home:list.places')}</h2>
        )}
        {places.map(item)}
      </nav>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none', marginTop: 8, paddingTop: 8, borderTop: '1px solid var(--border-dim)' }}>
        {userLabel ? (
          <span title={userLabel} style={{ flex: 1, minWidth: 0, paddingLeft: 10, fontSize: 12, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('home:account.signedInAs', { name: userLabel })}
          </span>
        ) : (
          <Button variant="secondary" onClick={onSignIn} style={{ marginRight: 'auto', padding: '8px 13px', fontSize: 13 }}>{t('home:account.signIn')}</Button>
        )}
        <Button variant="icon" onClick={onSettings} title={t('app:tabbar.settings')} aria-label={t('app:tabbar.settings')}>
          <Icon name="settings" />
        </Button>
      </div>
    </aside>
  );
}
