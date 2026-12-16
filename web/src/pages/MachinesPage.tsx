import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, LinkButton, useNotify } from '@pd/ui';
import { ConnectBar, ListEmpty, NO_PLACE, Notice, scopeOf, connectTarget, filterRows, matchesQuery, type MachineRow } from '@pd/machines';
import { isTodo, type ListId, type TodoList } from '../machines/lists';
import { MachineBrowser } from '../machines/MachineBrowser';
import { useMachinesData } from '../machines/MachinesContext';
import { useMachineActions } from '../machines/useMachineActions';
import { PageTitle } from '../components/PageHeader';
import { InviteComputer } from '../machines/InviteComputer';
import { pathFor } from '../routing/paths';

interface Props {
  list: ListId;
  /** Only the machines that came with this API key. */
  keyId?: string;
  onConnect: (peerId: string) => void;
  onClearKey: () => void;
  onDownloads: () => void;
}

const LIST_TITLE: Record<'recent' | 'online' | 'all', string> = {
  recent: 'home:list.recent', online: 'home:list.online', all: 'home:list.all',
};

export function MachinesPage({ list, ...rest }: Props) {
  return isTodo(list) ? <TodoPage list={list} onConnect={rest.onConnect} /> : <ConnectPage list={list} {...rest} />;
}

/** Find a machine and connect to it. */
function ConnectPage({ list, keyId, onConnect, onClearKey, onDownloads }: Props & { list: Exclude<ListId, TodoList> }) {
  const { t } = useTranslation(['machines', 'home']);
  const { notify } = useNotify();
  const { machines, places, status, sorted } = useMachinesData();
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const stale = status === 'error';

  // Everything a key brought in, also what waits for approval or is gone: the
  // page that links here counts them all.
  const ofKey = keyId ? new Set(machines.filter(m => m.api_key_id === keyId).map(m => m.peer_id)) : null;
  // An empty list would say the key has no machines; more likely it was
  // revoked or they moved. Show all of them, and say so.
  const unknownKey = ofKey !== null && status === 'ready' && ofKey.size === 0;
  const warned = useRef<string | null>(null);
  useEffect(() => {
    if (!unknownKey || warned.current === keyId) return;
    warned.current = keyId!;
    notify.warning(t('machines:keyFilter.unknown'));
  }, [unknownKey, keyId, notify, t]);
  const filtered = ofKey !== null && !unknownKey;

  const has = (r: MachineRow) => ofKey!.has(r.peerId);
  const { pending, rejected, uninstalled } = sorted.todo;
  const pool = filtered ? sorted.usable.filter(has) : sorted.usable;
  const rows = filtered
    ? [...pool, ...[pending, rejected, uninstalled].flat().filter(has)].filter(r => !searching || matchesQuery(r, query))
    : filterRows(pool, list, query);
  const title = searching
    ? t('home:list.matches')
    : filtered
      ? t('machines:keyFilter.title')
      : list in LIST_TITLE
        ? t(LIST_TITLE[list as keyof typeof LIST_TITLE])
        : list === NO_PLACE ? t('home:edit.noPlace') : places.find(p => list === scopeOf(p))?.path.join(' / ') ?? t('home:list.place');

  return (
    <MachineBrowser
      rows={rows} onConnect={onConnect}
      header={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <PageTitle>{t('home:connect.title')}</PageTitle>
            <InviteComputer />
          </div>
          <ConnectBar t={t} query={query} onQuery={setQuery} target={connectTarget(pool, query, stale)} matches={rows.length} signedIn onConnect={onConnect} />
        </div>
      }
      title={
        <>
          <h2 style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)' }}>{title}</h2>
          {filtered && (
            <span data-testid="key-filter-chip">
              <button type="button" data-pd-link data-testid="key-filter-clear" onClick={onClearKey}>{t('machines:keyFilter.clear')}</button>
            </span>
          )}
        </>
      }
      empty={
        <>
          <ListEmpty t={t} query={query} scope={list} loading={status === 'loading'} failed={stale} />
          {!searching && status === 'ready' && machines.length === 0 && (
            <div style={{ marginTop: 14, textAlign: 'center' }}>
              <LinkButton href={pathFor('downloads')} onClick={onDownloads}>{t('machines:getPeerDesk')}</LinkButton>
            </div>
          )}
        </>
      }
    />
  );
}

/** Machines to decide about: let in, turn down, or clear away. */
function TodoPage({ list, onConnect }: { list: TodoList; onConnect: (peerId: string) => void }) {
  const { t } = useTranslation(['machines', 'home']);
  const { machines, status, sorted, inactiveAfterDays } = useMachinesData();
  const { isAdmin, removeAll } = useMachineActions();
  const [query, setQuery] = useState('');
  const all = sorted.todo[list];
  const rows = all.filter(r => query.trim() === '' || matchesQuery(r, query));
  const category = list === 'inactive' || list === 'uninstalled' ? list : null;
  const note = list === 'pending' && !isAdmin ? t('machines:note.pendingMember') : t(`machines:note.${list}`, { count: inactiveAfterDays });

  return (
    <MachineBrowser
      rows={rows} onConnect={onConnect} clearing
      header={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <PageTitle>{t(`machines:lists.${list}`)}</PageTitle>
            <p style={{ maxWidth: 640, marginTop: 4, color: 'var(--text-2)' }}>{note}</p>
          </div>
          {all.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <input
                data-pd-search type="search" value={query} onChange={e => setQuery(e.target.value)}
                placeholder={t('machines:search')} aria-label={t('machines:searchLabel')} autoComplete="off" spellCheck={false}
              />
              {category && isAdmin && rows.length > 0 && (
                <Button
                  variant="danger" style={{ padding: '8px 14px', fontSize: 13 }}
                  onClick={() => {
                    const shown = new Set(rows.map(r => r.peerId));
                    void removeAll(category, machines.filter(m => shown.has(m.peer_id)).map(m => m.id));
                  }}
                >
                  {t('machines:delete.all', { count: rows.length })}
                </Button>
              )}
            </div>
          )}
        </div>
      }
      empty={all.length > 0 || status !== 'ready'
        ? <ListEmpty t={t} query={query} scope="all" loading={status === 'loading'} failed={status === 'error'} />
        : <Notice title={t(`machines:nothing.${list}`)} />}
    />
  );
}
