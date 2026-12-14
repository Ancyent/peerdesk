import { useState, type ReactNode } from 'react';
import type { T } from '../viewer/t';
import { Icon, type IconName } from './Icon';
import { countFor, NO_PLACE, scopeOf, type MachineRow, type Place, type Scope } from './list';

const CLOSED_KEY = 'pd_places_closed';
const ICON: Record<Place['type'], IconName> = { company: 'building', location: 'pin', group: 'folder' };

function readClosed(): Set<string> {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]');
    return new Set(Array.isArray(kept) ? kept.filter(k => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

export interface PlaceEntry { scope: Scope; label: string; icon: IconName; count: number; }

interface Props {
  t: T;
  places: Place[];
  rows: MachineRow[];
  /** Draws one of them: a button in the app, a link in a browser. */
  item: (entry: PlaceEntry) => ReactNode;
}

/** The organization as a tree: companies, their locations and the groups in
 *  those, each with how many machines are anywhere inside it. Empty ones are
 *  there too, or a place somebody just made would seem lost. What was folded
 *  stays folded the next time. */
export function PlaceTree({ t, places, rows, item }: Props) {
  const [closed, setClosed] = useState(readClosed);
  const parentOf = new Map(places.map(p => [p.key, p.parentKey]));
  const branches = new Set(parentOf.values());
  const folded = (p: Place) => {
    for (let k = p.parentKey; k; k = parentOf.get(k) ?? null) if (closed.has(k)) return true;
    return false;
  };
  const toggle = (key: string) => {
    const next = new Set(closed);
    if (!next.delete(key)) next.add(key);
    setClosed(next);
    try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...next])); } catch { /* full, or refused */ }
  };
  const loose = countFor(rows, NO_PLACE);

  return (
    <>
      {places.filter(p => !folded(p)).map(p => (
        <div key={p.key} data-pd-place style={{ paddingLeft: p.depth * 16 }}>
          {branches.has(p.key) ? (
            <button type="button" data-pd-twist aria-expanded={!closed.has(p.key)} aria-label={t('home:list.inside', { name: p.name })} onClick={() => toggle(p.key)}>
              <Icon name="chevron" size={13} />
            </button>
          ) : <i data-pd-twist />}
          {item({ scope: scopeOf(p), label: p.name, icon: ICON[p.type], count: countFor(rows, scopeOf(p)) })}
        </div>
      ))}
      {loose > 0 && (
        <div data-pd-place>
          <i data-pd-twist />
          {item({ scope: NO_PLACE, label: t('home:edit.noPlace'), icon: 'screen', count: loose })}
        </div>
      )}
    </>
  );
}
