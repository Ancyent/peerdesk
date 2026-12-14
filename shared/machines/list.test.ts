import { describe, it, expect } from 'vitest';
import { buildRows, connectTarget, countFor, filterRows, formatQuery, missingDigits, NO_PLACE, placesOf, type ApiMachine } from './list';
import { buildPickerNodes } from './placeNodes';

const m = (over: Partial<ApiMachine>): ApiMachine => ({
  id: over.peer_id ?? 'x', peer_id: '111111111', name: 'PC', os: 'Windows 11', is_online: true,
  last_seen_at: null, company_id: null, location_id: null, approval_status: 'approved',
  agent_version: '0.6.19', uninstalled_at: null, ...over,
});

const places = buildPickerNodes(
  [{ id: 'c1', name: 'Acme' }, { id: 'c2', name: 'Bolt' }],
  { c1: [{ id: 'l1', name: 'Main office' }, { id: 'l2', name: 'Warehouse' }], c2: [{ id: 'l3', name: 'Warehouse' }] },
  { l1: [{ id: 'g1', name: 'Tills' }] },
);

const machines = [
  m({ peer_id: '987654321', name: 'Reception PC', location_id: 'l1' }),
  m({ peer_id: '630118942', name: 'Über storage', location_id: 'l2' }),
  m({ peer_id: '778402615', name: 'Ana laptop', is_online: false, last_seen_at: '2026-12-13T08:00:00Z' }),
];
const build = (recents: string[] = [], own = '') => buildRows({ machines, places, recents, ownPeerId: own });

describe('buildRows', () => {
  it('names the place and keeps the state of each machine', () => {
    const rows = build();
    expect(rows.map(r => r.name)).toEqual(['Ana laptop', 'Reception PC', 'Über storage']);
    expect(rows[1]).toMatchObject({ peerId: '987654321', place: 'Main office', within: ['l1'], online: true });
    expect(rows[0]).toMatchObject({ online: false, lastSeenAt: '2026-12-13T08:00:00Z', place: null });
  });

  it('leaves out this machine, uninstalled ones and ones nobody approved', () => {
    const rows = buildRows({
      machines: [
        ...machines,
        m({ peer_id: '1', name: 'gone', uninstalled_at: '2026-01-01T00:00:00Z' }),
        m({ peer_id: '2', name: 'waiting', approval_status: 'pending' }),
        m({ peer_id: '3', name: 'denied', approval_status: 'denied' }),
      ],
      places, recents: [], ownPeerId: '987654321',
    });
    expect(rows.map(r => r.name)).toEqual(['Ana laptop', 'Über storage']);
  });

  it('keeps a recent ID the account does not know, without claiming a state', () => {
    const row = build(['555555555']).find(r => r.peerId === '555555555');
    expect(row).toMatchObject({ name: null, online: null, recentRank: 0 });
  });

  it('falls back to the company when a machine has no location', () => {
    const [row] = buildRows({
      machines: [m({ company_id: 'c1' })], places, recents: [], ownPeerId: '',
    });
    expect(row.place).toBe('Acme');
  });
});

describe('filterRows', () => {
  it('lists recents in the order they were used', () => {
    const rows = build(['778402615', '555555555', '987654321']);
    expect(filterRows(rows, 'recent', '').map(r => r.peerId)).toEqual(['778402615', '555555555', '987654321']);
  });

  it('filters by state and by place', () => {
    const rows = build(['555555555']);
    expect(filterRows(rows, 'online', '').map(r => r.name)).toEqual(['Reception PC', 'Über storage']);
    expect(filterRows(rows, 'place:l2', '').map(r => r.name)).toEqual(['Über storage']);
    expect(countFor(rows, 'all')).toBe(3);
  });

  it('finds a machine in its group, its location and its company', () => {
    const rows = buildRows({
      machines: [
        m({ peer_id: '1', name: 'Till', company_id: 'c1', location_id: 'l1', group_id: 'g1' }),
        m({ peer_id: '2', name: 'Desk', company_id: 'c1' }),
        m({ peer_id: '3', name: 'Stray' }),
      ], places, recents: ['555555555'], ownPeerId: '',
    });
    expect(filterRows(rows, 'place:c1', '').map(r => r.name)).toEqual(['Desk', 'Till']);
    expect(filterRows(rows, 'place:l1', '').map(r => r.name)).toEqual(['Till']);
    expect(filterRows(rows, 'place:g1', '').map(r => r.name)).toEqual(['Till']);
    expect(filterRows(rows, NO_PLACE, '').map(r => r.name), 'a bare ID is not one of them').toEqual(['Stray']);
  });

  it('tells two places with one name apart', () => {
    const names = placesOf(places);
    expect([names.get('l1'), names.get('l2'), names.get('l3'), names.get('g1')]).toEqual(['Main office', 'Acme, Warehouse', 'Bolt, Warehouse', 'Tills']);
  });

  it('searches every machine whatever the scope, ignoring case and diacritics', () => {
    const rows = build();
    expect(filterRows(rows, 'recent', 'uber').map(r => r.name)).toEqual(['Über storage']);
    expect(filterRows(rows, 'recent', 'RECEP').map(r => r.name)).toEqual(['Reception PC']);
  });

  it('matches the start of an ID, spaces or not', () => {
    expect(filterRows(build(), 'recent', '987 6').map(r => r.name)).toEqual(['Reception PC']);
  });

  it('finds a machine whose name is a number', () => {
    const rows = buildRows({ machines: [m({ peer_id: '444444444', name: '2051' })], places, recents: [], ownPeerId: '' });
    expect(filterRows(rows, 'all', '205')).toHaveLength(1);
  });
});

describe('connectTarget', () => {
  it('is nothing for an empty or partial ID', () => {
    expect(connectTarget(build(), '')).toBeNull();
    expect(connectTarget(build(), '555 5')).toBeNull();
  });

  it('is any full ID, known or not, even one marked offline', () => {
    expect(connectTarget(build(), '555 555 555')).toEqual({ peerId: '555555555', name: null });
    expect(connectTarget(build(), '778402615')).toEqual({ peerId: '778402615', name: 'Ana laptop' });
  });

  it('is the first match that is not offline', () => {
    expect(connectTarget(build(), 'rec')).toEqual({ peerId: '987654321', name: 'Reception PC' });
    expect(connectTarget(build(), 'ana')).toBeNull();
  });
});

describe('formatQuery', () => {
  it('groups a complete ID in threes, typed or pasted', () => {
    expect(formatQuery('987654321')).toBe('987 654 321');
    expect(formatQuery(' 987-654-321 ')).toBe('987 654 321');
  });

  it('leaves everything else exactly as typed', () => {
    for (const s of ['987654', '2 ', '01-', '2024 Laptop', 'Room 12 ', '9876543219']) expect(formatQuery(s)).toBe(s);
  });

  it('does not let a name that starts with digits lose its separators, key by key', () => {
    for (const name of ['2 birou', '01-Reception', '2024 Laptop']) {
      let field = '';
      for (const c of name) field = formatQuery(field + c);
      expect(field).toBe(name);
    }
  });
});

describe('numbers that are not an ID', () => {
  it('finds names by the digits in them', () => {
    const rows = buildRows({ machines: [m({ peer_id: '444444444', name: 'LAPTOP-2024' }), m({ peer_id: '333333333', name: 'TAG 123-456789' })], places, recents: [], ownPeerId: '' });
    expect(filterRows(rows, 'all', '2024').map(r => r.name)).toEqual(['LAPTOP-2024']);
    expect(filterRows(rows, 'all', '123 456 789').map(r => r.name)).toEqual(['TAG 123-456789']);
  });

  it('never cuts a longer number down to a valid ID', () => {
    expect(connectTarget(build(), '9876543219')).toBeNull();
    expect(missingDigits('9876543219')).toBeNull();
    expect(missingDigits('987654321')).toBe(0);
    expect(missingDigits('98765')).toBe(4);
  });

  it('can target a machine last seen offline when the states are old news', () => {
    expect(connectTarget(build(), 'ana', true)).toEqual({ peerId: '778402615', name: 'Ana laptop' });
  });
});
