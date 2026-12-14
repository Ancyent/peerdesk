import { describe, expect, it } from 'vitest';
import { buildPickerNodes } from '@pd/machines';
import type { MachineOut } from '../api/client';
import { listFor, sortMachines } from './lists';

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
let n = 0;
const machine = (name: string, over: Partial<MachineOut> = {}) => ({
  id: name, peer_id: String(100000000 + ++n), name, os: 'Linux', is_online: false, last_seen_at: ago(1), created_at: ago(400),
  company_id: null, location_id: null, group_id: null, approval_status: 'approved', uninstalled_at: null, agent_version: null, ...over,
} as MachineOut);
const sort = (machines: MachineOut[], recents: string[] = []) => sortMachines({ machines, places: [], recents, inactiveAfterDays: 30 });
const names = (rows: { name: string | null }[]) => rows.map(r => r.name);

describe('sortMachines', () => {
  it('puts each machine where it can be acted on', () => {
    const { usable, todo } = sort([
      machine('here', { is_online: true }), machine('away'), machine('long gone', { last_seen_at: ago(40) }),
      machine('new', { approval_status: 'pending' }), machine('turned down', { approval_status: 'denied', is_online: true }),
      machine('removed', { uninstalled_at: ago(2) }), machine('back again', { uninstalled_at: ago(2), is_online: true }),
    ]);
    expect(names(usable).sort()).toEqual(['away', 'back again', 'here', 'long gone']);
    expect(names(todo.pending)).toEqual(['new']);
    expect(names(todo.rejected)).toEqual(['turned down']);
    expect(names(todo.inactive)).toEqual(['long gone']);
    expect(names(todo.uninstalled)).toEqual(['removed']);
  });

  it('does not list a removed or rejected machine as a bare ID used lately', () => {
    const gone = machine('removed', { uninstalled_at: ago(2) });
    const { usable } = sort([gone], [gone.peer_id, '999999999']);
    expect(usable.map(r => r.peerId)).toEqual(['999999999']);
  });
});

describe('listFor', () => {
  const sorted = sort([machine('a', { location_id: 'l1' })]);
  it('opens what the address says', () => {
    expect(listFor('online', sorted, [])).toBe('online');
    expect(listFor('place:l1', sorted, [])).toBe('place:l1');
    expect(listFor('place:l2', sorted, buildPickerNodes([{ id: 'c1', name: 'Acme' }], { c1: [{ id: 'l2', name: 'Empty' }] }, {}))).toBe('place:l2');
  });
  it('stays on a list that just ran empty', () => {
    expect(listFor('pending', sorted, [])).toBe('pending');
  });
  it('opens the first useful one otherwise', () => {
    expect(listFor(undefined, sorted, [])).toBe('all');
    expect(listFor('place:unknown', sorted, [])).toBe('all');
    expect(listFor('nonsense', sort([], ['123456789']), [])).toBe('recent');
  });
});
