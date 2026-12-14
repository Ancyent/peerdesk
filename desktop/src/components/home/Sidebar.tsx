import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { Icon, PlaceTree, type IconName, type MachineRow, type Place, type Scope } from '@pd/machines';
import { isMac } from '../../lib/platform';
import { MAC_BAR } from '../macButtons';
import { UpdateBadge } from '../UpdateBadge';

export interface NavEntry { scope: Scope; label: string; count: number; icon: IconName; }

interface Props {
  /** The panel about this machine. */
  panel: ReactNode;
  scopes: NavEntry[];
  places: Place[];
  rows: MachineRow[];
  /** Null while a search is on: then no single list is open. */
  current: Scope | null;
  onPick: (scope: Scope) => void;
  /** Name or email of the signed-in user, null when signed out. */
  userLabel: string | null;
  /** Absent when there is no server to sign in to. */
  onSignIn?: () => void;
  onSettings: () => void;
}

export function Sidebar({ panel, scopes, places, rows, current, onPick, userLabel, onSignIn, onSettings }: Props) {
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
      {/* A Mac window has no title bar: its buttons are over this, and it is
          what the window is moved by. */}
      {isMac && (
        <div data-tauri-drag-region style={{ display: 'flex', flex: 'none', alignItems: 'center', justifyContent: 'flex-end', height: MAC_BAR, margin: '-12px -12px 0', paddingRight: 12 }}>
          <UpdateBadge short />
        </div>
      )}
      {panel}
      <nav data-pd-nav-list aria-label={t('home:list.machines')}>
        {scopes.map(item)}
        {places.length > 0 && (
          <h2 style={{ padding: '14px 10px 6px', fontSize: 12, fontWeight: 600, color: 'var(--text-3)' }}>{t('home:list.places')}</h2>
        )}
        {places.length > 0 && <PlaceTree t={t} places={places} rows={rows} item={item} />}
      </nav>
      <div data-pd-home-foot>
        {userLabel ? (
          <span title={userLabel} style={{ flex: 1, minWidth: 0, paddingLeft: 10, fontSize: 12, color: 'var(--text-2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {t('home:account.signedInAs', { name: userLabel })}
          </span>
        ) : onSignIn ? (
          <Button variant="secondary" onClick={onSignIn} style={{ marginRight: 'auto', padding: '8px 13px', fontSize: 13 }}>{t('home:account.signIn')}</Button>
        ) : <span style={{ flex: 1 }} />}
        <Button variant="icon" onClick={onSettings} title={t('app:tabbar.settings')} aria-label={t('app:tabbar.settings')}>
          <Icon name="settings" />
        </Button>
      </div>
    </aside>
  );
}
