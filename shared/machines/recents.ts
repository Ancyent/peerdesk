export interface RecentConnection {
  peerId: string;
  lastConnected: number;
}

const MAX = 8;

/** The IDs connected to lately, latest first, kept in the browser or the app
 *  under `key`. `storage` is asked for each time: it can be refused, and then
 *  nothing is kept. */
export function makeRecents(storage: () => Storage, key: string) {
  const get = (): RecentConnection[] => {
    try {
      const parsed = JSON.parse(storage().getItem(key) ?? '[]') as RecentConnection[];
      return Array.isArray(parsed) ? parsed.filter(r => typeof r?.peerId === 'string') : [];
    } catch {
      return [];
    }
  };
  return {
    get,
    add(peerId: string): RecentConnection[] {
      const next = [{ peerId, lastConnected: Date.now() }, ...get().filter(r => r.peerId !== peerId)].slice(0, MAX);
      try { storage().setItem(key, JSON.stringify(next)); } catch { /* full, or refused */ }
      return next;
    },
    clear(): void {
      try { storage().removeItem(key); } catch { /* nothing kept */ }
    },
  };
}

export type Recents = ReturnType<typeof makeRecents>;
