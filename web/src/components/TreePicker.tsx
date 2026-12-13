import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotify } from '@pd/ui';
import { Icon, type IconName } from '@pd/machines';
import { useAuth } from '../auth/useAuth';
import { api, type CompanyOut, type LocationOut, type GroupOut } from '../api/client';
import { localizeError } from '../api/errors';
import { buildPickerNodes, filterNodes, type PickerNode } from './treePicker';

interface Props {
  /** The currently selected node, or null for "no placement". */
  value: PickerNode | null;
  onChange: (node: PickerNode | null) => void;
  /** Disables the trigger (e.g. while there is no auth token yet). */
  disabled?: boolean;
}

const field: CSSProperties = {
  width: '100%', boxSizing: 'border-box', display: 'flex', alignItems: 'center',
  justifyContent: 'space-between', gap: 8, padding: '9px 12px', font: 'inherit', fontSize: 14,
  border: '1px solid var(--border-dim)', borderRadius: 8,
  background: 'var(--bg-hover)', color: 'var(--text-1)', cursor: 'pointer',
  textAlign: 'left',
};
const searchInput: CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '7px 10px', font: 'inherit', fontSize: 13,
  border: '1px solid var(--border-dim)', borderRadius: 7,
  background: 'var(--bg-surface)', color: 'var(--text-1)',
};
const icon: Record<PickerNode['type'], IconName> = { company: 'building', location: 'pin', group: 'folder' };

export function TreePicker({ value, onChange, disabled }: Props) {
  const { t } = useTranslation('organization');
  const { accessToken } = useAuth();
  const { notify } = useNotify();
  const [open, setOpen] = useState(false);
  const [nodes, setNodes] = useState<PickerNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  // Index of the highlighted option: 0 is "no placement", then the shown nodes.
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;

  // Shared by every load below so a failed request always tells the user
  // something went wrong instead of quietly rendering an empty tree, which
  // reads as "this company has no locations" -- the same failure mode
  // OrgTree's notifyLoadFailed was introduced to fix (web/src/components/OrgTree.tsx).
  const notifyLoadFailed = (e: unknown) => notify.error(t('notify:loadFailed'), { detail: localizeError(e) });

  // Eager-load the whole visible tree the first time the popover opens. The tree
  // is small and everything comes through the account-filtered list endpoints,
  // so loading it all up front is what lets search filter correctly without ever
  // surfacing a node the caller could not otherwise see.
  useEffect(() => {
    if (!open || loaded || !accessToken) return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      const companies = await api.companies.list(accessToken).catch((e) => { notifyLoadFailed(e); return [] as CompanyOut[]; });
      const locsByCo: Record<string, LocationOut[]> = {};
      const grpsByLoc: Record<string, GroupOut[]> = {};
      await Promise.all(companies.map(async co => {
        const locs = await api.locations.list(accessToken, co.id).catch((e) => { notifyLoadFailed(e); return [] as LocationOut[]; });
        locsByCo[co.id] = locs;
        await Promise.all(locs.map(async loc => {
          grpsByLoc[loc.id] = await api.groups.list(accessToken, loc.id).catch((e) => { notifyLoadFailed(e); return [] as GroupOut[]; });
        }));
      }));
      if (cancelled) return;
      setNodes(buildPickerNodes(companies, locsByCo, grpsByLoc));
      setLoaded(true);
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [open, loaded, accessToken]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close on click outside and on Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const shown = filterNodes(nodes, query);
  const options: (PickerNode | null)[] = [null, ...nodes.filter(n => shown.has(n.key))];
  const current = Math.min(active, options.length - 1);
  const label = value ? value.path.join(' / ') : t('organization:picker.noPlacement');

  // Keep the highlighted option in view while arrowing through a long list.
  useEffect(() => {
    if (!open) return;
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' });
  }, [open, current]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (node: PickerNode | null) => {
    onChange(node); setOpen(false); setQuery('');
    triggerRef.current?.focus();
  };

  const openPicker = () => {
    if (disabled) return;
    if (open) { setOpen(false); return; }
    // Start on the current choice, so Enter straight away keeps it.
    const at = value ? nodes.findIndex(n => n.key === value.key) : -1;
    setActive(at >= 0 ? at + 1 : 0);
    setOpen(true);
  };

  // The search field is a combobox: focus stays in it while the arrow keys
  // move the highlight through the listbox and Enter picks.
  const onSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') setActive(Math.min(current + 1, options.length - 1));
    else if (e.key === 'ArrowUp') setActive(Math.max(current - 1, 0));
    else if (e.key === 'PageDown') setActive(Math.min(current + 8, options.length - 1));
    else if (e.key === 'PageUp') setActive(Math.max(current - 8, 0));
    else if (e.key === 'Enter') pick(options[current]);
    else return;
    e.preventDefault();
  };

  const option = (node: PickerNode | null, i: number) => {
    const selected = node ? value?.key === node.key : value === null;
    const highlighted = i === current;
    return (
      <div key={node?.key ?? '__none__'} id={optionId(i)} role="option" aria-selected={selected}
        onClick={() => pick(node)}
        onMouseMove={() => { if (!highlighted) setActive(i); }}
        style={{
          display: 'flex', alignItems: 'center', gap: 7,
          padding: '7px 10px', paddingLeft: 10 + (node?.depth ?? 0) * 16, fontSize: 13,
          borderRadius: 7, cursor: 'pointer',
          color: 'var(--text-1)',
          fontWeight: selected ? 600 : 400,
          background: selected ? 'color-mix(in srgb, var(--accent) 16%, transparent)' : highlighted ? 'var(--bg-hover)' : 'transparent',
          boxShadow: highlighted ? 'inset 0 0 0 1px var(--accent)' : 'none',
        }}>
        {node && <span style={{ display: 'flex', flex: 'none', color: 'var(--text-2)' }}><Icon name={icon[node.type]} size={16} /></span>}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {node ? node.name : t('organization:picker.noPlacement')}
        </span>
      </div>
    );
  };

  return (
    <div ref={wrapRef} style={{ position: 'relative', flex: 1, minWidth: 180 }}>
      <button type="button" ref={triggerRef} onClick={openPicker} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={t('organization:picker.triggerLabel', { value: label })}
        style={{ ...field, opacity: disabled ? 0.5 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          color: value ? 'var(--text-1)' : 'var(--text-3)' }}>{label}</span>
        <span style={{ display: 'flex', flex: 'none', color: 'var(--text-3)', transform: 'rotate(90deg)' }}><Icon name="chevron" size={14} /></span>
      </button>

      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 20,
          background: 'var(--bg-surface)', border: '1px solid var(--border-dim)',
          borderRadius: 8, boxShadow: '0 8px 24px rgba(0,0,0,0.35)', overflow: 'hidden',
        }}>
          <div style={{ padding: 8, borderBottom: '1px solid var(--border-dim)' }}>
            <input autoFocus value={query}
              onChange={e => { setQuery(e.target.value); setActive(e.target.value.trim() ? 1 : 0); }}
              onKeyDown={onSearchKeyDown}
              role="combobox" aria-expanded aria-controls={listId} aria-autocomplete="list"
              aria-activedescendant={optionId(current)}
              aria-label={t('organization:picker.searchLabel')}
              placeholder={t('organization:picker.search')} style={searchInput} />
          </div>
          <div style={{ maxHeight: 260, overflow: 'auto', padding: 4 }}>
            <div id={listId} role="listbox" aria-label={t('organization:picker.searchLabel')}>
              {options.map((n, i) => option(n, i))}
            </div>
            {loading && <div style={{ padding: '8px 10px', fontSize: 13, color: 'var(--text-2)' }}>{t('organization:picker.loading')}</div>}
            {!loading && loaded && nodes.length === 0 && (
              <div style={{ padding: '8px 10px', fontSize: 13, color: 'var(--text-2)' }}>{t('organization:picker.noOrganizations')}</div>
            )}
            {!loading && loaded && query.trim() && options.length === 1 && (
              <div role="status" style={{ padding: '8px 10px', fontSize: 13, color: 'var(--text-2)' }}>{t('organization:picker.noResults')}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
