import type { MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon, countFor, type IconName } from '@pd/machines';
import { useAuth } from '../auth/useAuth';
import { TODO_LISTS, type ListId, type TodoList } from '../machines/lists';
import { useMachinesData } from '../machines/MachinesContext';
import { isPlainLeftClick, pathFor } from '../routing/paths';
import type { AppPage } from './AppShell';

const TODO_ICON: Record<TodoList, IconName> = { pending: 'check', rejected: 'stop', inactive: 'moon', uninstalled: 'trash' };

const MANAGE: { page: AppPage; icon: IconName; label: string; admin?: true }[] = [
  { page: 'team', icon: 'people', label: 'nav:team', admin: true },
  { page: 'organization', icon: 'building', label: 'nav:organization' },
  { page: 'api-keys', icon: 'key', label: 'nav:apiKeys', admin: true },
  { page: 'downloads', icon: 'download', label: 'nav:downloads' },
  { page: 'branding', icon: 'palette', label: 'nav:branding', admin: true },
  // For the whole account; one's own are under one's name.
  { page: 'account-settings', icon: 'wrench', label: 'nav:accountSettings', admin: true },
];

interface Props {
  page: AppPage;
  /** The list that is open, on the machines page. */
  list: ListId | null;
  onNavigate: (page: AppPage, params?: Record<string, string>) => void;
}

/** Everything there is to open, each a link of its own so it can also go to
 *  another tab. */
export function SideNav({ page, list, onNavigate }: Props) {
  const { t } = useTranslation(['nav', 'home', 'machines']);
  const { role } = useAuth();
  const { sorted, places, status } = useMachinesData();
  const { usable, todo } = sorted;

  const link = (key: string, href: string, icon: IconName, label: string, active: boolean, open: () => void, count?: number, due = false) => (
    <a
      key={key} data-pd-nav-item data-due={due || undefined} href={href} title={label}
      aria-current={active ? 'page' : undefined}
      onClick={(e: MouseEvent) => {
        if (!isPlainLeftClick(e)) return;   // the browser's: a new tab
        e.preventDefault();
        open();
      }}
    >
      <Icon name={icon} />
      <span>{label}</span>
      {count !== undefined && <small>{count}</small>}
    </a>
  );
  const listLink = (id: ListId, icon: IconName, label: string, count: number, due = false) =>
    link(id, pathFor('machines', null, { list: id }), icon, label, page === 'machines' && list === id, () => onNavigate('machines', { list: id }), status === 'loading' ? undefined : count, due);

  const shownPlaces = places
    .map(p => ({ ...p, id: `place:${p.id}` as const }))
    .filter(p => countFor(usable, p.id) > 0 || list === p.id);

  return (
    <nav data-pd-nav-list aria-label={t('nav:menu')}>
      {listLink('recent', 'clock', t('home:list.recent'), countFor(usable, 'recent'))}
      {listLink('online', 'online', t('home:list.online'), countFor(usable, 'online'))}
      {listLink('all', 'stack', t('home:list.all'), countFor(usable, 'all'))}
      {TODO_LISTS.filter(id => todo[id].length > 0 || list === id).map(id => (
        listLink(id, TODO_ICON[id], t(`machines:lists.${id}`), todo[id].length, id === 'pending' && todo.pending.length > 0)
      ))}
      {shownPlaces.length > 0 && <><hr /><h2>{t('home:list.places')}</h2></>}
      {shownPlaces.map(p => listLink(p.id, 'folder', p.name, countFor(usable, p.id)))}
      <hr /><h2>{t('nav:manage')}</h2>
      {MANAGE.filter(m => !m.admin || role === 'admin').map(m => (
        link(m.page, pathFor(m.page), m.icon, t(m.label), page === m.page, () => onNavigate(m.page))
      ))}
    </nav>
  );
}
