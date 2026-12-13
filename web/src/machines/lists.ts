import { buildRows, countFor, placesOf, toRow, type MachineRow, type Place, type Scope } from '@pd/machines';
import type { MachineOut } from '../api/client';
import { machineCategory } from './lifecycle';

/** Lists of machines to decide about, next to those to connect to. */
export type TodoList = 'pending' | 'rejected' | 'inactive' | 'uninstalled';
export type ListId = Scope | TodoList;

export const TODO_LISTS: TodoList[] = ['pending', 'rejected', 'inactive', 'uninstalled'];
export const isTodo = (id: ListId): id is TodoList => (TODO_LISTS as string[]).includes(id);

/** What can be done with a machine. `inactive` ones can still be connected to,
 *  so they are in "All machines" too. */
export function standing(m: MachineOut, inactiveAfterDays: number): 'usable' | TodoList {
  if (m.approval_status === 'pending') return 'pending';
  if (m.approval_status !== 'approved') return 'rejected';
  const category = machineCategory(m, inactiveAfterDays);
  return category === 'active' ? 'usable' : category;
}

interface Input {
  machines: MachineOut[];
  places: Place[];
  recents: string[];
  inactiveAfterDays: number;
}

export interface Sorted {
  /** Everything that can be connected to, and the bare IDs used lately. */
  usable: MachineRow[];
  todo: Record<TodoList, MachineRow[]>;
}

export function sortMachines({ machines, places, recents, inactiveAfterDays }: Input): Sorted {
  const names = placesOf(places);
  const todo: Sorted['todo'] = { pending: [], rejected: [], inactive: [], uninstalled: [] };
  const out: MachineOut[] = [];
  for (const m of [...machines].sort((a, b) => a.name.localeCompare(b.name))) {
    const is = standing(m, inactiveAfterDays);
    if (is !== 'usable') todo[is].push(toRow(m, names));
    // One that is back online outranks an old uninstall report.
    if (is === 'usable' || is === 'inactive') out.push({ ...m, uninstalled_at: null });
  }
  // Not among the usable ones, yet known: not a bare ID either.
  const apart = new Set([...todo.pending, ...todo.rejected, ...todo.uninstalled].map(r => r.peerId));
  return { usable: buildRows({ machines: out, places, recents: recents.filter(id => !apart.has(id)), ownPeerId: '' }), todo };
}

/** The list an address asks for, or the first one worth opening when it asks
 *  for none or for a place that is not there. One that just ran empty stays
 *  open and says so: another list appearing by itself would be mistaken for
 *  it. */
export function listFor(asked: string | undefined, { usable }: Sorted, places: Place[]): ListId {
  if (asked === 'recent' || asked === 'online' || asked === 'all') return asked;
  if (asked && (TODO_LISTS as string[]).includes(asked)) return asked as TodoList;
  if (asked?.startsWith('place:') && (countFor(usable, asked as Scope) > 0 || places.some(p => asked === `place:${p.id}`))) return asked as Scope;
  return countFor(usable, 'recent') > 0 ? 'recent' : 'all';
}
