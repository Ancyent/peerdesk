import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm, useNotify } from '@pd/ui';
import { Icon, type IconName } from '@pd/machines';
import { useAuth } from '../auth/useAuth';
import { api, type CompanyOut, type LocationOut, type GroupOut, type GrantOut } from '../api/client';
import { localizeError } from '../api/errors';
import {
  childTypeOf, renameInList, removeFromList, renameInRecord, removeFromRecord, coveredBy,
  type NodeType, type GrantNode,
} from './orgTreeOps';

export type OrgNode =
  | { type: 'all' }
  | { type: 'company';  id: string }
  | { type: 'location'; id: string }
  | { type: 'group';    id: string };

/** Lets a caller (the per-member access editor) turn OrgTree into a checkbox
 *  tree without OrgTree itself knowing anything about grants beyond the pure
 *  `coveredBy` computation. Omitting this prop entirely (the organization
 *  page's usage) renders the tree exactly as before. */
export interface OrgTreeSelectable {
  grants: GrantOut[];
  onToggle: (node: GrantNode, checked: boolean) => void;
}

interface Props {
  selected: OrgNode;
  onSelect: (node: OrgNode) => void;
  machineCounts: Record<string, number>;
  selectable?: OrgTreeSelectable;
  /** Something in it was added, renamed or deleted. */
  onChanged?: () => void;
}

const iconBtn: CSSProperties = { display: 'grid', placeItems: 'center', width: 24, height: 24, padding: 0, background: 'none', border: 'none', cursor: 'pointer', borderRadius: 6, color: 'var(--text-2)' };
const NODE_ICON: Record<NodeType, IconName> = { company: 'building', location: 'pin', group: 'folder' };
const checkboxStyle: CSSProperties = { marginRight: 4, flexShrink: 0 };
const viaLabel: CSSProperties = { fontSize: 11, color: 'var(--text-3)', whiteSpace: 'nowrap' };
const inputStyle: CSSProperties = { flex: 1, minWidth: 0, padding: '5px 8px', font: 'inherit', border: '1px solid var(--border-dim)', borderRadius: 7, background: 'var(--bg-surface)', color: 'var(--text-1)' };
const confirmBtn: CSSProperties = { display: 'grid', placeItems: 'center', flex: 'none', width: 28, background: 'var(--accent)', color: 'var(--accent-ink)', border: 'none', borderRadius: 7, cursor: 'pointer' };

function TreeIcon({ name }: { name: IconName }) {
  return <span aria-hidden style={{ display: 'flex', flex: 'none', color: 'var(--text-2)' }}><Icon name={name} size={16} /></span>;
}

/** Points right on a closed branch, down on an open one. */
function Twist({ open }: { open: boolean }) {
  return (
    <span aria-hidden style={{ display: 'flex', flex: 'none', margin: '0 -3px 0 -4px', color: 'var(--text-3)', transform: open ? 'rotate(90deg)' : undefined }}>
      <Icon name="chevron" size={13} />
    </span>
  );
}

export function OrgTree({ selected, onSelect, machineCounts, selectable, onChanged }: Props) {
  const { t } = useTranslation('organization');
  const { accessToken, role } = useAuth();
  // The server lets only administrators change it.
  const canEdit = !selectable && role === 'admin';
  const { notify } = useNotify();
  const [companies, setCompanies] = useState<CompanyOut[]>([]);
  const [locations, setLocations] = useState<Record<string, LocationOut[]>>({});
  const [groups, setGroups] = useState<Record<string, GroupOut[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  // Roving tab stop: the one row Tab lands on; arrow keys move it.
  const [focusKey, setFocusKey] = useState('all');
  const treeRef = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{ type: NodeType; id: string } | null>(null);
  const [editName, setEditName] = useState('');
  const [addingChild, setAddingChild] = useState<{ type: 'company' | 'location'; id: string } | null>(null);
  const [childName, setChildName] = useState('');
  const confirm = useConfirm();

  // Shared by every tree fetch/mutation below so a failed request always
  // tells the admin something went wrong instead of quietly rendering an
  // empty branch (which reads as "this company has no locations") or doing
  // nothing at all when they click add/rename/delete.
  const notifyLoadFailed = (e: unknown) => notify.error(t('notify:loadFailed'), { detail: localizeError(e) });
  const notifySaveFailed = (e: unknown) => notify.error(t('notify:organization.saveFailed'), { detail: localizeError(e) });

  useEffect(() => {
    if (!accessToken) return;
    api.companies.list(accessToken).then(setCompanies).catch(notifyLoadFailed);
  }, [accessToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const expand = (id: string) => setExpanded(prev => { const n = new Set(prev); n.add(id); return n; });

  const toggle = async (id: string, type: 'company' | 'location') => {
    const next = new Set(expanded);
    if (next.has(id)) { next.delete(id); setExpanded(next); return; }
    next.add(id); setExpanded(next);
    if (!accessToken) return;
    if (type === 'company' && !locations[id]) {
      const locs = await api.locations.list(accessToken, id).catch((e) => { notifyLoadFailed(e); return [] as LocationOut[]; });
      setLocations(p => ({ ...p, [id]: locs }));
    }
    if (type === 'location' && !groups[id]) {
      const grps = await api.groups.list(accessToken, id).catch((e) => { notifyLoadFailed(e); return [] as GroupOut[]; });
      setGroups(p => ({ ...p, [id]: grps }));
    }
  };

  const addCompany = async () => {
    if (!accessToken || !newName.trim()) return;
    const co = await api.companies.create(accessToken, newName.trim()).catch((e) => { notifySaveFailed(e); return null; });
    if (co) { setCompanies(p => [...p, co]); setNewName(''); setAdding(false); onChanged?.(); }
  };

  const startEdit = (type: NodeType, id: string, name: string) => { setEditing({ type, id }); setEditName(name); };
  const cancelEdit = () => { setEditing(null); setEditName(''); };
  const commitEdit = async () => {
    if (!accessToken || !editing || !editName.trim()) { cancelEdit(); return; }
    const { type, id } = editing; const name = editName.trim();
    if (type === 'company') { const r = await api.companies.update(accessToken, id, name).catch((e) => { notifySaveFailed(e); return null; }); if (r) setCompanies(p => renameInList(p, id, name)); }
    else if (type === 'location') { const r = await api.locations.update(accessToken, id, name).catch((e) => { notifySaveFailed(e); return null; }); if (r) setLocations(p => renameInRecord(p, id, name)); }
    else { const r = await api.groups.update(accessToken, id, name).catch((e) => { notifySaveFailed(e); return null; }); if (r) setGroups(p => renameInRecord(p, id, name)); }
    cancelEdit();
    onChanged?.();
  };

  const startAddChild = async (type: 'company' | 'location', id: string) => {
    if (accessToken) {
      if (type === 'company' && !locations[id]) {
        const locs = await api.locations.list(accessToken, id).catch((e) => { notifyLoadFailed(e); return [] as LocationOut[]; });
        setLocations(p => (p[id] ? p : { ...p, [id]: locs }));
      }
      if (type === 'location' && !groups[id]) {
        const grps = await api.groups.list(accessToken, id).catch((e) => { notifyLoadFailed(e); return [] as GroupOut[]; });
        setGroups(p => (p[id] ? p : { ...p, [id]: grps }));
      }
    }
    setAddingChild({ type, id }); setChildName(''); expand(id);
  };
  const cancelAddChild = () => { setAddingChild(null); setChildName(''); };
  const commitAddChild = async () => {
    if (!accessToken || !addingChild || !childName.trim()) { cancelAddChild(); return; }
    const { type, id } = addingChild; const name = childName.trim();
    if (type === 'company') { const loc = await api.locations.create(accessToken, id, name).catch((e) => { notifySaveFailed(e); return null; }); if (loc) setLocations(p => ({ ...p, [id]: [...(p[id] ?? []), loc] })); }
    else { const grp = await api.groups.create(accessToken, id, name).catch((e) => { notifySaveFailed(e); return null; }); if (grp) setGroups(p => ({ ...p, [id]: [...(p[id] ?? []), grp] })); }
    cancelAddChild();
    onChanged?.();
  };

  const doDelete = async (type: NodeType, id: string, name: string) => {
    if (!accessToken) return;
    // Deleting a company or location takes everything under it along, so it
    // gets the same full confirm dialog as every other destructive action.
    const ok = await confirm({
      title: t('organization:tree.deleteTitle'),
      message: t(`organization:tree.deleteMessage.${type}`, { name }),
      confirmLabel: t('organization:tree.delete'),
      cancelLabel: t('notify:cancel'),
      tone: 'danger',
    });
    if (!ok) return;
    if (type === 'company') {
      try {
        await api.companies.delete(accessToken, id);
        setCompanies(p => removeFromList(p, id));
        setLocations(p => { const n = { ...p }; delete n[id]; return n; });
      } catch (e) { notifySaveFailed(e); /* leave state intact */ }
    } else if (type === 'location') {
      try {
        await api.locations.delete(accessToken, id);
        setLocations(p => removeFromRecord(p, id));
        setGroups(p => { const n = { ...p }; delete n[id]; return n; });
      } catch (e) { notifySaveFailed(e); /* leave state intact */ }
    } else {
      try {
        await api.groups.delete(accessToken, id);
        setGroups(p => removeFromRecord(p, id));
      } catch (e) { notifySaveFailed(e); /* leave state intact */ }
    }
    onChanged?.();
  };


  const isSelected = (node: OrgNode) => {
    if (selected.type !== node.type) return false;
    if (node.type === 'all') return true;
    return (selected as { id: string }).id === (node as { id: string }).id;
  };

  const keyOf = (node: OrgNode) => (node.type === 'all' ? 'all' : `${node.type}:${node.id}`);

  // Rows in display order, read from the DOM so arrow keys always follow what
  // is on screen (a collapsed branch renders no rows).
  const rows = () => Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []);
  const focusRow = (el: HTMLElement | undefined) => {
    if (!el) return;
    setFocusKey(el.dataset.key ?? 'all');
    el.focus();
  };
  // After a rename or an add, the field that had focus is gone; hand focus
  // back to the row it belonged to rather than dropping it on <body>.
  const refocus = (key: string) => setTimeout(() => {
    treeRef.current?.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus();
  }, 0);

  // The rows rendered right now, so the tab stop can fall back to a visible
  // row when its own row is collapsed away or deleted.
  const visibleKeys: string[] = ['all'];
  for (const co of companies) {
    visibleKeys.push(`company:${co.id}`);
    if (!expanded.has(co.id)) continue;
    for (const loc of locations[co.id] ?? []) {
      visibleKeys.push(`location:${loc.id}`);
      if (!expanded.has(loc.id)) continue;
      for (const grp of groups[loc.id] ?? []) visibleKeys.push(`group:${grp.id}`);
    }
  }
  const tabKey = visibleKeys.includes(focusKey) ? focusKey
    : visibleKeys.includes(keyOf(selected)) ? keyOf(selected) : 'all';

  interface RowSpec {
    node: OrgNode;
    level: number;
    name: string;
    parentKey?: string;
    /** For a company or location: the branch this row opens and closes. */
    branch?: { type: 'company' | 'location'; expanded: boolean };
    /** What a click, Enter (and Space, outside selectable mode) does. */
    activate: () => void;
    /** Selectable mode: the row's checkbox. Space toggles it. */
    check?: { checked: boolean; disabled: boolean; toggle: (checked: boolean) => void };
    /** Selectable mode: "via <ancestor>" when access comes from higher up. */
    via?: string;
    paddingLeft?: number;
  }

  const onRowKeyDown = (e: KeyboardEvent<HTMLDivElement>, spec: RowSpec) => {
    // Keys pressed in the rename field or on a button inside the row are theirs.
    if (e.target !== e.currentTarget) return;
    const list = rows();
    const i = list.indexOf(e.currentTarget);
    const { node, branch } = spec;
    switch (e.key) {
      case 'ArrowDown': focusRow(list[i + 1]); break;
      case 'ArrowUp': focusRow(list[i - 1]); break;
      case 'Home': focusRow(list[0]); break;
      case 'End': focusRow(list[list.length - 1]); break;
      case 'ArrowRight':
        if (branch && node.type !== 'all') {
          if (!branch.expanded) void toggle(node.id, branch.type);
          else if (list[i + 1]?.dataset.parent === keyOf(node)) focusRow(list[i + 1]);
        }
        break;
      case 'ArrowLeft':
        if (branch?.expanded && node.type !== 'all') void toggle(node.id, branch.type);
        else if (spec.parentKey) focusRow(list.find(el => el.dataset.key === spec.parentKey));
        break;
      case 'Enter': spec.activate(); break;
      case ' ':
        if (spec.check) { if (!spec.check.disabled) spec.check.toggle(!spec.check.checked); }
        else spec.activate();
        break;
      case 'F2':
        if (canEdit && node.type !== 'all') startEdit(node.type, node.id, spec.name);
        break;
      case 'Delete':
        if (canEdit && node.type !== 'all') void doDelete(node.type, node.id, spec.name);
        break;
      default: return;
    }
    e.preventDefault();
  };

  const row = (spec: RowSpec, content: ReactNode) => {
    const key = keyOf(spec.node);
    const sel = isSelected(spec.node);
    return (
      <div
        role="treeitem"
        className="pd-tree-row"
        data-key={key}
        data-parent={spec.parentKey}
        aria-level={spec.level}
        aria-selected={sel}
        aria-expanded={spec.branch ? spec.branch.expanded : undefined}
        aria-checked={spec.check ? spec.check.checked : undefined}
        aria-label={spec.via ? `${spec.name} (${spec.via})` : spec.name}
        tabIndex={key === tabKey ? 0 : -1}
        onFocus={e => { if (e.target === e.currentTarget) setFocusKey(key); }}
        onKeyDown={e => onRowKeyDown(e, spec)}
        onClick={spec.activate}
        style={{
          ...ns(spec.node),
          ...(spec.paddingLeft !== undefined ? { paddingLeft: spec.paddingLeft } : {}),
          // Inside the scroll box: an outside ring would be clipped.
          outlineOffset: -2,
        }}
      >
        {content}
      </div>
    );
  };

  const ns = (node: OrgNode): CSSProperties => ({
    display: 'flex', alignItems: 'center', gap: 7, minHeight: 32, boxSizing: 'border-box', padding: '3px 8px', borderRadius: 8,
    cursor: 'pointer', fontSize: 13, userSelect: 'none',
    background: isSelected(node) ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : 'transparent',
    color: 'var(--text-1)',
    fontWeight: isSelected(node) ? 600 : 400,
  });

  const badge = (id: string) => machineCounts[id]
    ? <span className="pd-tree-badge" style={{ marginLeft: 'auto', color: 'var(--text-3)', fontSize: 12, fontWeight: 400 }}>{machineCounts[id]}</span>
    : null;

  const checkbox = (check: NonNullable<RowSpec['check']>) => (
    // The row itself carries the checked state and Space toggles it, so the
    // box is for the mouse only and stays out of the tab order.
    <input type="checkbox" checked={check.checked} disabled={check.disabled}
      tabIndex={-1} aria-hidden
      onClick={e => e.stopPropagation()}
      onChange={e => check.toggle(e.target.checked)}
      style={checkboxStyle} />
  );

  const nameCell = (type: NodeType, id: string, name: string) =>
    editing && editing.type === type && editing.id === id ? (
      <input autoFocus value={editName} onChange={e => setEditName(e.target.value)}
        aria-label={t('organization:tree.rename')}
        onClick={e => e.stopPropagation()}
        onKeyDown={e => {
          e.stopPropagation();
          if (e.key === 'Enter') void commitEdit().then(() => refocus(`${type}:${id}`));
          if (e.key === 'Escape') { cancelEdit(); refocus(`${type}:${id}`); }
        }}
        style={inputStyle} />
    ) : (
      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
    );

  const trailing = (type: NodeType, id: string, name: string) => {
    // Add/rename/delete are destructive tree edits. In selectable mode
    // (the per-member access editor) the caller is choosing WHAT a member
    // can see, not managing the org tree -- rendering them here would put a
    // hover-away delete button one misclick from cascading a company's
    // locations and groups while someone is just trying to grant access.
    if (!canEdit) return badge(id);
    if (editing && editing.id === id) return badge(id);
    const child = childTypeOf(type);
    // Shown on hover, on keyboard focus within the row, and always on touch
    // screens (see .pd-tree-actions in branding.css).
    return (
      <>
        {badge(id)}
        <span className="pd-tree-actions" onClick={e => e.stopPropagation()}>
          {child && (
            <button title={child === 'location' ? t('organization:tree.addLocation') : t('organization:tree.addGroup')} aria-label={child === 'location' ? t('organization:tree.addLocation') : t('organization:tree.addGroup')}
              style={iconBtn} onClick={() => startAddChild(type as 'company' | 'location', id)}><Icon name="plus" size={15} /></button>
          )}
          <button title={t('organization:tree.rename')} aria-label={t('organization:tree.rename')} style={iconBtn} onClick={() => startEdit(type, id, name)}><Icon name="edit" size={15} /></button>
          <button title={t('organization:tree.delete')} aria-label={t('organization:tree.delete')} style={iconBtn} onClick={() => doDelete(type, id, name)}><Icon name="trash" size={15} /></button>
        </span>
      </>
    );
  };

  const addChildField = (placeholder: string, paddingLeft: number, parentKey: string) => (
    <div role="none" style={{ display: 'flex', gap: 4, paddingLeft, marginTop: 4 }}>
      <input autoFocus value={childName} onChange={e => setChildName(e.target.value)}
        aria-label={placeholder}
        onKeyDown={e => {
          if (e.key === 'Enter') void commitAddChild().then(() => refocus(parentKey));
          if (e.key === 'Escape') { cancelAddChild(); refocus(parentKey); }
        }}
        placeholder={placeholder} style={inputStyle} />
      <button title={t('organization:tree.confirm')} aria-label={t('organization:tree.confirm')} style={confirmBtn} onClick={commitAddChild}><Icon name="check" size={15} /></button>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', fontSize: 13 }}>
      <div style={{ minHeight: 44, boxSizing: 'border-box', padding: '4px 10px 4px 16px', borderBottom: '1px solid var(--border-dim)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontWeight: 600, color: 'var(--text-1)' }}>{t('organization:tree.title')}</span>
        {role === 'admin' && <button onClick={() => setAdding(true)} title={t('organization:tree.addCompany')} aria-label={t('organization:tree.addCompany')} style={{ ...iconBtn, width: 30, height: 30, color: 'var(--accent)' }}><Icon name="plus" /></button>}
      </div>
      <div style={{ flex: 1, overflow: 'auto', padding: 8 }}>
        <div ref={treeRef} role="tree" aria-label={t('organization:tree.title')}>
          <div role="none" style={{ marginBottom: 4 }}>
            {row({ node: { type: 'all' }, level: 1, name: t('organization:tree.all'), activate: () => onSelect({ type: 'all' }) }, (
              <><TreeIcon name="stack" /><span>{t('organization:tree.all')}</span></>
            ))}
          </div>
          {companies.map(co => {
            const companyCov = selectable ? coveredBy(selectable.grants, { type: 'company', id: co.id }) : null;
            const coKey = `company:${co.id}`;
            const coOpen = expanded.has(co.id);
            const coCheck = companyCov ? {
              checked: companyCov.checked, disabled: companyCov.via !== null,
              toggle: (c: boolean) => selectable!.onToggle({ type: 'company', id: co.id }, c),
            } : undefined;
            return (
            <div key={co.id} role="none">
              {row({
                node: { type: 'company', id: co.id }, level: 1, name: co.name,
                branch: { type: 'company', expanded: coOpen },
                activate: () => { onSelect({ type: 'company', id: co.id }); void toggle(co.id, 'company'); },
                check: coCheck,
              }, (
                <>
                  {coCheck && checkbox(coCheck)}
                  <Twist open={coOpen} />
                  <TreeIcon name={NODE_ICON.company} />
                  {nameCell('company', co.id, co.name)}
                  {/* A company has no ancestor in this tree, so companyCov.via is always null
                      -- there's nothing to label here, unlike location/group below. */}
                  {trailing('company', co.id, co.name)}
                </>
              ))}
              {coOpen && (
                <>
                  {(locations[co.id] ?? []).map(loc => {
                    const locationCov = selectable
                      ? coveredBy(selectable.grants, { type: 'location', id: loc.id, companyId: co.id })
                      : null;
                    const locKey = `location:${loc.id}`;
                    const locOpen = expanded.has(loc.id);
                    const locCheck = locationCov ? {
                      checked: locationCov.checked, disabled: locationCov.via !== null,
                      toggle: (c: boolean) => selectable!.onToggle({ type: 'location', id: loc.id, companyId: co.id }, c),
                    } : undefined;
                    // The only possible ancestor of a location is its company, already in scope.
                    const locVia = locationCov && locationCov.via !== null ? t('organization:tree.via', { name: co.name }) : undefined;
                    return (
                    <div key={loc.id} role="none">
                      {row({
                        node: { type: 'location', id: loc.id }, level: 2, name: loc.name, parentKey: coKey,
                        branch: { type: 'location', expanded: locOpen },
                        activate: () => { onSelect({ type: 'location', id: loc.id }); void toggle(loc.id, 'location'); },
                        check: locCheck, via: locVia,
                        paddingLeft: 24,
                      }, (
                        <>
                          {locCheck && checkbox(locCheck)}
                          <Twist open={locOpen} />
                          <TreeIcon name={NODE_ICON.location} />
                          {nameCell('location', loc.id, loc.name)}
                          {locVia && <span style={viaLabel}>{locVia}</span>}
                          {trailing('location', loc.id, loc.name)}
                        </>
                      ))}
                      {locOpen && (
                        <>
                          {(groups[loc.id] ?? []).map(grp => {
                            const groupCov = selectable
                              ? coveredBy(selectable.grants, { type: 'group', id: grp.id, companyId: co.id, locationId: loc.id })
                              : null;
                            const grpCheck = groupCov ? {
                              checked: groupCov.checked, disabled: groupCov.via !== null,
                              toggle: (c: boolean) => selectable!.onToggle(
                                { type: 'group', id: grp.id, companyId: co.id, locationId: loc.id }, c,
                              ),
                            } : undefined;
                            // The only possible ancestors of a group are its location (nearest) and company.
                            const grpVia = groupCov && groupCov.via !== null
                              ? t('organization:tree.via', { name: groupCov.via === loc.id ? loc.name : co.name })
                              : undefined;
                            return (
                              <div key={grp.id} role="none">
                                {row({
                                  node: { type: 'group', id: grp.id }, level: 3, name: grp.name, parentKey: locKey,
                                  activate: () => onSelect({ type: 'group', id: grp.id }),
                                  check: grpCheck, via: grpVia,
                                  paddingLeft: 42,
                                }, (
                                  <>
                                    {grpCheck && checkbox(grpCheck)}
                                    <TreeIcon name={NODE_ICON.group} />
                                    {nameCell('group', grp.id, grp.name)}
                                    {grpVia && <span style={viaLabel}>{grpVia}</span>}
                                    {trailing('group', grp.id, grp.name)}
                                  </>
                                ))}
                              </div>
                            );
                          })}
                          {addingChild && addingChild.type === 'location' && addingChild.id === loc.id &&
                            addChildField(t('organization:tree.groupNamePlaceholder'), 42, locKey)}
                        </>
                      )}
                    </div>
                    );
                  })}
                  {addingChild && addingChild.type === 'company' && addingChild.id === co.id &&
                    addChildField(t('organization:tree.locationNamePlaceholder'), 24, coKey)}
                </>
              )}
            </div>
            );
          })}
        </div>
        {adding && (
          <div style={{ display: 'flex', gap: 4, marginTop: 8 }}>
            <input autoFocus value={newName} onChange={e => setNewName(e.target.value)}
              aria-label={t('organization:tree.companyNamePlaceholder')}
              onKeyDown={e => { if (e.key === 'Enter') addCompany(); if (e.key === 'Escape') { setAdding(false); setNewName(''); } }}
              placeholder={t('organization:tree.companyNamePlaceholder')} style={inputStyle} />
            <button onClick={addCompany} title={t('organization:tree.confirm')} aria-label={t('organization:tree.confirm')} style={confirmBtn}><Icon name="check" size={15} /></button>
          </div>
        )}
      </div>
    </div>
  );
}
