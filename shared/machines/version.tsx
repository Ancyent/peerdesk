import { useEffect, useRef, useState } from 'react';
import type { T } from '../viewer/t';

const HOUR = 3_600_000;

const parts = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim())?.slice(1).map(Number);

/** Whether `latest` is a newer release. Says no to anything it cannot read. */
export function isOlder(version: string | null, latest: string | null): boolean {
  const a = parts(version ?? ''), b = parts(latest ?? '');
  if (!a || !b) return false;
  const i = a.findIndex((n, at) => n !== b[at]);
  return i >= 0 && a[i] < b[i];
}

/** The version of the release the server offers, looked up now and then; null
 *  until known. `fetchTag` changes with the server and is null without one. */
export function useLatestVersion(fetchTag: (() => Promise<string>) | null): string | null {
  const [latest, setLatest] = useState<string | null>(null);
  const current = useRef(fetchTag);
  useEffect(() => {
    current.current = fetchTag;
    setLatest(null);
    if (!fetchTag) return;
    const look = () => {
      // A server without releases has none to compare with: not an error.
      fetchTag().then((tag) => { if (current.current === fetchTag) setLatest(tag.replace(/^v/, '')); }).catch(() => {});
    };
    look();
    const timer = setInterval(look, HOUR);
    return () => { current.current = null; clearInterval(timer); };
  }, [fetchTag]);
  return latest;
}

/** The PeerDesk a machine runs, and the newer one when there is one. */
export function AgentVersion({ t, version, latest }: { t: T; version: string; latest: string | null }) {
  return (
    <>
      {version}
      {isOlder(version, latest) && <small data-pd-newer>{t('home:list.newer', { version: latest })}</small>}
    </>
  );
}
