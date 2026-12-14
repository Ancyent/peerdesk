import { useCallback, useEffect, useRef, useState } from 'react';

export const REACHABLE_POLL_MS = 20_000;
/** After a failed check, look again sooner: a server that is back should show
 *  as back quickly. */
export const REACHABLE_RETRY_MS = 5_000;
const TIMEOUT_MS = 8_000;

/** Whether the PeerDesk server answers. Null until the first answer, and when
 *  no server is set. One failed check is not an outage (a laptop waking up
 *  fails its first request), so it takes two in a row to say false. */
export function useServerReachable(serverUrl: string | null) {
  const [reachable, setReachable] = useState<boolean | null>(null);
  const checkRef = useRef<() => void>(() => {});

  useEffect(() => {
    setReachable(null);
    if (!serverUrl) { checkRef.current = () => {}; return; }
    const url = `${serverUrl.replace(/\/+$/, '')}/api/health`;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: AbortController | null = null;

    const check = async () => {
      clearTimeout(timer);
      abort?.abort();
      const mine = new AbortController();
      abort = mine;
      const limit = setTimeout(() => mine.abort(), TIMEOUT_MS);
      let ok = false;
      try {
        ok = (await fetch(url, { signal: mine.signal, cache: 'no-store' })).ok;
      } catch {
        ok = false;
      } finally {
        clearTimeout(limit);
      }
      // A newer check replaced this one, or the hook is gone.
      if (stopped || abort !== mine) return;
      failures = ok ? 0 : failures + 1;
      if (ok) setReachable(true);
      else if (failures >= 2) setReachable(false);
      timer = setTimeout(() => { void check(); }, ok ? REACHABLE_POLL_MS : REACHABLE_RETRY_MS);
    };

    checkRef.current = () => { void check(); };
    void check();
    return () => { stopped = true; clearTimeout(timer); abort?.abort(); };
  }, [serverUrl]);

  const check = useCallback(() => checkRef.current(), []);
  return { reachable, check };
}
