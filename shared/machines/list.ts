import { formatPeerId } from '../viewer/peerId';

/** What the machine list on the home screen shows, worked out with no React and
 *  no network: merging the account's machines with the IDs used recently on
 *  this computer, filtering, and deciding what Enter connects to. */

/** The fields of the server's MachineOut this app reads. */
export interface ApiMachine {
  id: string;
  peer_id: string;
  name: string;
  os: string | null;
  is_online: boolean;
  last_seen_at: string | null;
  company_id: string | null;
  location_id: string | null;
  group_id?: string | null;
  /** Absent from servers that cannot name it. */
  group_name?: string | null;
  approval_status: string;
  agent_version: string | null;
  uninstalled_at?: string | null;
  /** This person keeps a password for it in their account. */
  has_saved_password?: boolean;
  /** Absent from servers older than the setting. */
  auto_update?: boolean;
}

/** A location, or a company for machines that sit directly under one. */
export interface Place { id: string; name: string; }

export interface MachineRow {
  peerId: string;
  /** Null for an ID the signed-in account does not know. */
  name: string | null;
  os: string | null;
  placeId: string | null;
  place: string | null;
  group: string | null;
  /** Null when nobody told us: not this account's machine, or signed out. */
  online: boolean | null;
  lastSeenAt: string | null;
  version: string | null;
  /** Position in the recently used list, 0 being the latest; null if not in it. */
  recentRank: number | null;
}

export type Scope = 'recent' | 'online' | 'all' | `place:${string}`;

export const PEER_ID_LENGTH = 9;
export const isPeerId = (s: string) => /^\d{9}$/.test(s);

const digitsOf = (s: string) => s.replace(/\D/g, '');
/** Digits, optionally separated the way people write or paste IDs. */
const looksLikeId = (s: string) => /^[\d\s-]*\d[\d\s-]*$/.test(s);
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

interface Input {
  machines: ApiMachine[];
  places: Place[];
  /** Peer IDs, latest first. */
  recents: string[];
  ownPeerId: string;
}

interface NamedCompany { id: string; name: string; }
interface NamedLocation { id: string; name: string; company_id: string; }

/** Companies and their locations as one list. Two companies can each have a
 *  "Warehouse"; those get the company in front, or the menu would show the
 *  same word twice. */
export function namePlaces(companies: NamedCompany[], locations: NamedLocation[]): Place[] {
  const uses = new Map<string, number>();
  for (const l of locations) uses.set(l.name, (uses.get(l.name) ?? 0) + 1);
  const companyNames = new Map(companies.map(c => [c.id, c.name]));
  return [
    ...companies.map(({ id, name }) => ({ id, name })),
    ...locations.map(l => ({
      id: l.id,
      name: uses.get(l.name)! > 1 ? `${companyNames.get(l.company_id)}, ${l.name}` : l.name,
    })),
  ];
}

export const placesOf = (places: Place[]): ReadonlyMap<string, string> => new Map(places.map(p => [p.id, p.name]));

/** One of the account's machines, as a list shows it. */
export function toRow(m: ApiMachine, places: ReadonlyMap<string, string>, recentRank: number | null = null): MachineRow {
  const placeId = m.location_id ?? m.company_id;
  return {
    peerId: m.peer_id, name: m.name, os: m.os,
    placeId, place: (placeId && places.get(placeId)) || null, group: m.group_name ?? null,
    online: m.is_online, lastSeenAt: m.last_seen_at, version: m.agent_version, recentRank,
  };
}

export function buildRows({ machines, places, recents, ownPeerId }: Input): MachineRow[] {
  const names = placesOf(places);
  const rank = new Map(recents.map((id, i) => [id, i]));
  const rows: MachineRow[] = machines
    .filter(m => m.approval_status === 'approved' && !m.uninstalled_at && m.peer_id !== ownPeerId)
    .map(m => toRow(m, names, rank.get(m.peer_id) ?? null))
    .sort((a, b) => a.name!.localeCompare(b.name!));

  const known = new Set(rows.map(r => r.peerId));
  for (const peerId of recents) {
    if (known.has(peerId) || peerId === ownPeerId) continue;
    rows.push({
      peerId, name: null, os: null, placeId: null, place: null, group: null,
      online: null, lastSeenAt: null, version: null, recentRank: rank.get(peerId)!,
    });
  }
  return rows;
}

function inScope(row: MachineRow, scope: Scope): boolean {
  if (scope === 'recent') return row.recentRank !== null;
  // Everything else is about the account's machines, not bare IDs.
  if (row.name === null) return false;
  if (scope === 'online') return row.online === true;
  if (scope === 'all') return true;
  return row.placeId === scope.slice('place:'.length);
}

export function countFor(rows: MachineRow[], scope: Scope): number {
  return rows.filter(r => inScope(r, scope)).length;
}

/** The rows to show. A query searches all of them: someone typing a name does
 *  not care which list was open. */
export function filterRows(rows: MachineRow[], scope: Scope, query: string): MachineRow[] {
  if (!query.trim()) {
    const out = rows.filter(r => inScope(r, scope));
    return scope === 'recent' ? out.sort((a, b) => a.recentRank! - b.recentRank!) : out;
  }
  return rows.filter(r => matchesQuery(r, query));
}

/** By name, accents and capitals aside, or by the start of the ID. */
export function matchesQuery(r: MachineRow, query: string): boolean {
  const q = fold(query.trim());
  const idStart = looksLikeId(q) ? digitsOf(q) : null;
  return (idStart !== null && r.peerId.startsWith(idStart))
    || (r.name !== null && (fold(r.name).includes(q)
      // The field groups nine digits in threes; a name may hold them in one run.
      || (idStart !== null && r.name.replace(/[\s-]/g, '').includes(idStart))));
}

export interface ConnectTarget { peerId: string; name: string | null; }

/** What Enter connects to, or null. A complete ID always counts, even for a
 *  machine listed as offline: the list can be a heartbeat behind, and the
 *  person typing the ID may know better. `stale` says the states are old news,
 *  so an offline one rules nothing out. */
export function connectTarget(rows: MachineRow[], query: string, stale = false): ConnectTarget | null {
  const q = query.trim();
  if (!q) return null;
  if (looksLikeId(q) && digitsOf(q).length === PEER_ID_LENGTH) {
    const peerId = digitsOf(q);
    return { peerId, name: rows.find(r => r.peerId === peerId)?.name ?? null };
  }
  const hit = filterRows(rows, 'all', q).find(r => stale || r.online !== false);
  return hit ? { peerId: hit.peerId, name: hit.name } : null;
}

/** How many digits an ID being typed still needs; null when it is not an ID,
 *  which includes a number too long to be one. */
export function missingDigits(query: string): number | null {
  const q = query.trim();
  const missing = PEER_ID_LENGTH - digitsOf(q).length;
  return looksLikeId(q) && missing >= 0 ? missing : null;
}

/** Groups a complete ID in threes. Anything else stays exactly as typed: until
 *  then "2 birou" and "01-Reception" look like IDs too, and rewriting a number
 *  under the caret while someone corrects it gives a different number. */
export function formatQuery(value: string): string {
  const complete = looksLikeId(value) && digitsOf(value).length === PEER_ID_LENGTH;
  return complete ? formatPeerId(digitsOf(value)) : value;
}
