import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useConfirm, useNotify } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api, type MachineOut } from '../api/client';
import { localizeError } from '../api/errors';
import { MachineCard } from '../components/MachineCard';
import { MACHINE_GRID } from '../components/machineGrid';
import { PageHeader } from '../components/PageHeader';
import { formatDate } from '../i18n/format';
import { DEFAULT_INACTIVE_AFTER_DAYS, machineCategory, type MachineCategory } from '../machines/lifecycle';

type CleanupCategory = 'inactive' | 'uninstalled';
type Tab = 'active' | 'pending' | CleanupCategory;
const TABS: Tab[] = ['active', 'pending', 'inactive', 'uninstalled'];

interface Props {
  onConnect: (machine: MachineOut) => void;
  /** api_key_id to filter the list by, e.g. from /machines?key=<id>. */
  filterKeyId?: string;
}

export function MachinesPage({ onConnect, filterKeyId }: Props) {
  const { t } = useTranslation('machines');
  const { accessToken, role } = useAuth();
  const confirm = useConfirm();
  const { notify } = useNotify();
  const [machines, setMachines] = useState<MachineOut[]>([]);
  const [pending, setPending] = useState<MachineOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<Tab>('active');
  const [inactiveAfterDays, setInactiveAfterDays] = useState(DEFAULT_INACTIVE_AFTER_DAYS);
  const [keyFilter, setKeyFilter] = useState(filterKeyId);
  // Adjust state during render (React's documented pattern for deriving state
  // from a changed prop) rather than in an effect, so a back/forward navigation
  // that changes `filterKeyId` doesn't cost an extra render pass.
  const [prevFilterKeyId, setPrevFilterKeyId] = useState(filterKeyId);
  if (filterKeyId !== prevFilterKeyId) {
    setPrevFilterKeyId(filterKeyId);
    setKeyFilter(filterKeyId);
  }

  const load = () => {
    if (!accessToken) return;
    Promise.all([
      api.machines.list(accessToken),
      api.machines.listByStatus(accessToken, 'pending'),
    ])
      .then(([all, pend]) => {
        setMachines(all.filter(m => m.approval_status !== 'pending'));
        setPending(pend);
      })
      .catch((e) => notify.error(t('notify:loadFailed'), { detail: localizeError(e) }))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(); }, [accessToken]);

  // The account's inactivity threshold splits Active from Inactive. On any
  // failure the default stands: the tabs still work, just with 30 days.
  useEffect(() => {
    if (!accessToken) return;
    Promise.resolve()
      .then(() => api.accountSettings.get(accessToken))
      .then(s => setInactiveAfterDays(s.inactive_after_days))
      .catch(() => {});
  }, [accessToken]);

  const handleApprove = async (id: string) => {
    if (!accessToken) return;
    try {
      await api.machines.approve(accessToken, id);
      // No success toast: the row visibly moving out of the pending list and
      // into the active tab already confirms the approval happened.
    } catch (e) {
      notify.error(t('notify:machines.approveFailed'), { detail: localizeError(e) });
    }
    load();
  };

  const handleDeny = async (id: string) => {
    if (!accessToken) return;
    const m = pending.find(x => x.id === id);
    const ok = await confirm({
      title: t('notify:confirm.denyMachineTitle'),
      message: t('notify:confirm.denyMachineMessage', { name: m?.name ?? '', peerId: m?.peer_id ?? '' }),
      confirmLabel: t('notify:confirm.denyMachineAction'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.machines.deny(accessToken, id);
      // No success toast: the row disappearing from the pending list is
      // itself the confirmation.
    } catch (e) {
      notify.error(t('notify:machines.denyFailed'), { detail: localizeError(e) });
    }
    load();
  };

  const handleDelete = async (id: string) => {
    if (!accessToken) return;
    const m = machines.find(x => x.id === id);

    const ok = await confirm({
      title: t('notify:confirm.deleteMachineTitle'),
      message: t('machines:page.deleteConfirm', { name: m?.name ?? '', peerId: m?.peer_id ?? '' }),
      confirmLabel: t('notify:confirm.deleteMachineAction'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;

    try {
      await api.machines.remove(accessToken, id);
      notify.success(t('notify:machines.deleted'));
    } catch (e) {
      notify.error(t('notify:machines.deleteFailed'), { detail: localizeError(e) });
    }
    load();
  };

  const handleForget = async (m: MachineOut) => {
    if (!accessToken) return;
    const ok = await confirm({
      title: t('notify:confirm.forgetPasswordTitle'),
      message: t('notify:confirm.forgetPasswordMessage', { name: m.name }),
      confirmLabel: t('notify:confirm.forgetPasswordAction'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api.machines.clearSavedPassword(accessToken, m.id);
      notify.success(t('notify:machines.forgotten'));
    } catch (e) {
      notify.error(t('notify:machines.forgetFailed'), { detail: localizeError(e) });
    }
    load();
  };

  const matchingActive = keyFilter ? machines.filter(m => m.api_key_id === keyFilter) : machines;
  const matchingPending = keyFilter ? pending.filter(m => m.api_key_id === keyFilter) : pending;
  // Gated on `!loading`: while the fetch is in flight `machines`/`pending` are
  // still `[]`, so any active `keyFilter` would otherwise match nothing on
  // the very first commit and this would go true before the real data ever
  // had a chance to load. Also checks both lists — a key whose machines are
  // all pending (or a zero-machine key) is a valid filter, not an unknown
  // one, so only treat it as unknown when neither list has a match.
  const filterMatchedNothing = !loading && !!keyFilter && matchingActive.length === 0 && matchingPending.length === 0;
  const shownActive = filterMatchedNothing ? machines : matchingActive;
  const shownPending = filterMatchedNothing ? pending : matchingPending;

  // Warn once when the filter matches nothing and fall back to the full list —
  // an empty list would imply the key genuinely has no machines, which is not
  // what happened here (the key may have been revoked, or its machines moved).
  const warnedRef = useRef(false);
  useEffect(() => {
    // A changed filter (including one restored via back/forward) deserves its
    // own chance to warn — otherwise a genuinely unknown key silently passes
    // once an earlier one has already latched the ref.
    warnedRef.current = false;
  }, [keyFilter]);
  useEffect(() => {
    if (filterMatchedNothing && !warnedRef.current) {
      warnedRef.current = true;
      notify.warning(t('machines:keyFilter.unknown'));
    }
  }, [filterMatchedNothing, notify, t]);

  const matchesSearch = (m: MachineOut) =>
    m.name.toLowerCase().includes(search.toLowerCase()) || m.peer_id.includes(search);
  const byCategory: Record<MachineCategory, MachineOut[]> = { active: [], inactive: [], uninstalled: [] };
  for (const m of shownActive) byCategory[machineCategory(m, inactiveAfterDays)].push(m);
  const tabMachines = (c: MachineCategory) => byCategory[c]
    .filter(matchesSearch)
    .sort((a, b) => Number(b.is_online) - Number(a.is_online));
  const filtered = tabMachines('active');
  const cleanupTab: CleanupCategory | null = tab === 'inactive' || tab === 'uninstalled' ? tab : null;
  const cleanupShown = cleanupTab ? tabMachines(cleanupTab) : [];

  const handleDeleteAll = async () => {
    if (!accessToken || !cleanupTab || cleanupShown.length === 0) return;
    const ok = await confirm({
      title: t('machines:page.deleteAllTitle'),
      message: t('machines:page.deleteAllConfirm', { count: cleanupShown.length }),
      confirmLabel: t('notify:confirm.deleteMachineAction'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;
    try {
      const out = await api.machines.cleanup(accessToken, cleanupTab, cleanupShown.map(m => m.id));
      // The server re-checks each machine; one that came back since the list
      // loaded is left alone, and the admin should know why it is still there.
      const skipped = cleanupShown.length - out.deleted.length;
      notify.success(t('notify:machines.deletedMany', { count: out.deleted.length }), {
        detail: skipped > 0 ? t('notify:machines.skippedMany', { count: skipped }) : undefined,
      });
    } catch (e) {
      notify.error(t('notify:machines.deleteFailed'), { detail: localizeError(e) });
    }
    load();
  };

  const tabCount: Record<Tab, number> = {
    active: byCategory.active.length,
    pending: pending.length,
    inactive: byCategory.inactive.length,
    uninstalled: byCategory.uninstalled.length,
  };
  const tabLabel = (k: Tab) => `${t(`machines:page.tabs.${k}`)}${tabCount[k] > 0 ? ` (${tabCount[k]})` : ''}`;

  return (
    <div style={{ padding: '20px 24px', maxWidth: 900, minHeight: '100%' }}>
      <PageHeader
        title={t('machines:page.title')}
        meta={
          <>
            <span style={{ fontSize: 12, color: 'var(--green)', background: 'var(--green-bg)', border: '1px solid var(--green-glow)', padding: '2px 8px', borderRadius: 10 }}>
              {t('machines:page.onlineCount', { count: machines.filter(m => m.is_online).length })}
            </span>
            {pending.length > 0 && (
              <button type="button" onClick={() => setTab('pending')}
                style={{ font: 'inherit', fontSize: 12, color: 'var(--yellow)', background: 'rgba(251,191,36,0.08)', border: '1px solid rgba(251,191,36,0.2)', padding: '2px 8px', borderRadius: 10, cursor: 'pointer' }}>
                {t('machines:page.pendingApproval', { count: pending.length })}
              </button>
            )}
          </>
        }
        actions={
          <input className="pd-search" value={search} onChange={e => setSearch(e.target.value)}
            placeholder={t('machines:page.search')} aria-label={t('machines:page.searchLabel')}
            style={{ boxSizing: 'border-box', padding: '6px 12px', fontSize: 13, border: '1px solid var(--border-dim)', borderRadius: 6, background: 'var(--bg-surface)', color: 'var(--text-1)' }} />
        }
      />

      {/* Tabs */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 0, marginBottom: 16, borderBottom: '1px solid var(--border-dim)' }}>
        {TABS.map(tabKey => (
          <button key={tabKey} onClick={() => setTab(tabKey)} style={{ padding: '8px 16px', fontSize: 13, fontWeight: tab === tabKey ? 600 : 400, color: tab === tabKey ? 'var(--accent-2)' : 'var(--text-2)', background: 'none', border: 'none', borderBottom: tab === tabKey ? '2px solid var(--accent-2)' : '2px solid transparent', cursor: 'pointer' }}>
            {tabLabel(tabKey)}
          </button>
        ))}
      </div>

      {loading && <p style={{ color: 'var(--text-3)' }}>{t('machines:page.loading')}</p>}

      {/* Active tab */}
      {!loading && tab === 'active' && (
        <>
          {keyFilter && !filterMatchedNothing && (
            <div data-testid="key-filter-chip" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', marginBottom: 8, background: 'var(--bg-hover)', border: '1px solid var(--border-dim)', borderRadius: 8, fontSize: 12, color: 'var(--text-2)' }}>
              <span>{t('machines:keyFilter.showing')}</span>
              <button
                data-testid="key-filter-clear"
                onClick={() => {
                  setKeyFilter(undefined);
                  window.history.replaceState({}, '', '/machines');
                }}
                style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 12, padding: 0 }}
              >
                {t('machines:keyFilter.clear')}
              </button>
            </div>
          )}
          {filtered.length === 0 && (
            <div style={{ padding: 32, border: '1px dashed var(--border)', borderRadius: 8, textAlign: 'center', color: 'var(--text-3)' }}>
              {search
                ? t('machines:page.emptySearch')
                : byCategory.inactive.length + byCategory.uninstalled.length > 0
                  ? t('machines:page.emptyActive')
                  : t('machines:page.emptyNone')}
            </div>
          )}
          <div style={MACHINE_GRID}>
            {filtered.map(m => <MachineCard key={m.id} machine={m} onConnect={onConnect} onDelete={handleDelete} onForget={handleForget} />)}
          </div>
        </>
      )}

      {/* Inactive / Uninstalled tabs */}
      {!loading && cleanupTab && (
        <>
          {cleanupShown.length > 0 && role === 'admin' && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
              <Button variant="danger" onClick={() => void handleDeleteAll()} style={{ fontSize: 12, padding: '7px 14px' }}>
                🗑 {t('machines:page.deleteAll', { count: cleanupShown.length })}
              </Button>
            </div>
          )}
          {cleanupShown.length === 0 && (
            <div style={{ padding: 32, border: '1px dashed var(--border)', borderRadius: 8, textAlign: 'center', color: 'var(--text-3)' }}>
              {search ? t('machines:page.emptySearch') : (cleanupTab === 'inactive' ? t('machines:page.noInactive', { count: inactiveAfterDays }) : t('machines:page.noUninstalled'))}
            </div>
          )}
          <div style={MACHINE_GRID}>
            {cleanupShown.map(m => <MachineCard key={m.id} machine={m} onConnect={onConnect} onDelete={handleDelete} onForget={handleForget} cleanup={cleanupTab} />)}
          </div>
        </>
      )}

      {/* Pending tab */}
      {!loading && tab === 'pending' && (
        <>
          {shownPending.length === 0 && (
            <div style={{ padding: 32, border: '1px dashed var(--border)', borderRadius: 8, textAlign: 'center', color: 'var(--text-3)' }}>
              {t('machines:page.noPending')}
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {shownPending.map(m => (
              <div key={m.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '12px 16px', background: 'rgba(251,191,36,0.08)', border: '1px solid rgba(251,191,36,0.25)', borderRadius: 8 }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>{m.name}</div>
                    {m.approval_status === 'pending' && (
                      <span style={{
                        fontSize: 11, color: 'var(--text-3)', background: 'var(--bg-hover)',
                        border: '1px solid var(--border-dim)', borderRadius: 10, padding: '1px 8px',
                      }}>
                        {t('machines:page.pendingBadge')}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>
                    {t('machines:page.idLine', { peerId: m.peer_id, os: m.os ?? t('machines:page.unknownOs'), date: formatDate(m.created_at) })}
                  </div>
                </div>
                <Button onClick={() => handleApprove(m.id)} style={{ padding: '6px 14px', fontSize: 13 }}>
                  {t('machines:page.approve')}
                </Button>
                <Button variant="danger" onClick={() => handleDeny(m.id)} style={{ padding: '6px 14px', fontSize: 13 }}>
                  {t('machines:page.deny')}
                </Button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
