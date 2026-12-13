import { createContext, useContext, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-shell';
import { useNotify } from '@pd/ui';
import { useSettingsContext } from '../context/AppContext';
import { canHost } from '../lib/platform';
import { getPhoneServer, usePhoneServer } from '../phone/server';
import { cmpVer, shouldPrompt } from './shouldPrompt';

const SIX_HOURS = 6 * 60 * 60 * 1000;
const RELEASES_PAGE = 'https://github.com/Ancyent/peerdesk/releases/latest';

interface UpdateInfo { version: string; current_version: string; notes: string; pub_date: string }
interface UpdateStateJson { skip_version?: string; snooze_until?: number | null }

type Status = 'idle' | 'checking' | 'downloading' | 'error';

interface UpdateValue {
  current: string; latest: string | null; notes: string;
  status: Status; progress: number; available: boolean;
  promptOpen: boolean; isAndroid: boolean;
  /** A check got an answer since the app started. */
  checked: boolean;
  /** The last try to install did not work. */
  installFailed: boolean;
  check: (manual?: boolean) => Promise<void>;
  install: () => Promise<void>;
  openDownloadPage: () => Promise<void>;
  snooze: () => Promise<void>;
  skip: () => Promise<void>;
  dismiss: () => void;
}

const Ctx = createContext<UpdateValue | null>(null);

const isAndroid = !canHost;

interface Release { version?: string; tag_name?: string; body?: string; assets?: Array<{ name: string; browser_download_url: string }> }

/** A phone app cannot install over itself: it says there is a newer one and
 *  opens its download. Null when the server has no release for phones. */
async function phoneRelease(): Promise<(UpdateInfo & { url: string }) | null> {
  const server = getPhoneServer();
  if (!server) throw new Error('no server');
  const res = await fetch(`${server}/api/releases/latest`);
  if (!res.ok) throw new Error(`releases: ${res.status}`);
  const release = await res.json() as Release;
  const apks = (release.assets ?? []).filter(a => a.name.endsWith('.apk'));
  // One file for every phone, or one per processor; nearly all are arm64.
  const apk = apks.length === 1 ? apks[0] : apks.find(a => /arm64|aarch64|universal/.test(a.name));
  if (!apk) return null;
  return {
    version: (release.version ?? release.tag_name ?? '').replace(/^v/, ''), current_version: '', pub_date: '',
    notes: release.body ?? '', url: new URL(apk.browser_download_url, server).href,
  };
}

export function UpdateProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { notify } = useNotify();
  // Refs (not deps) for check(): notify/t only need to be current when the
  // catch block runs, and keeping them out of check's own identity keeps the
  // auto-check effect below (deps: [..., check]) from re-running on language
  // switches — it only re-runs when loaded/auto_update actually change.
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const tRef = useRef(t);
  tRef.current = t;
  const { settings, loaded } = useSettingsContext();
  const [current, setCurrent] = useState('');
  const [latest, setLatest] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [progress, setProgress] = useState(0);
  const [checked, setChecked] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [skipVersion, setSkipVersion] = useState('');
  const page = useRef(RELEASES_PAGE);
  const [snoozeUntil, setSnoozeUntil] = useState<number | null>(null);
  // Set when check(true) (manual) runs; forces the dialog open for the current
  // available update even if it was previously skipped/snoozed. Cleared by
  // dismiss()/persist() (Skip, Later, No).
  const [forced, setForced] = useState(false);

  // Silent: reading our own version on mount, nothing the user did or can act on.
  useEffect(() => { getVersion().then(setCurrent).catch(() => {}); }, []);

  // Load skip/snooze bookkeeping once. Uses state (not refs) so the initial
  // load re-renders and promptOpen is recomputed once it resolves — otherwise
  // a check() that resolves first can prompt for an already-skipped/snoozed
  // version and the stale prompt won't clear (ref writes don't re-render).
  // Silent: background bookkeeping load on mount, not a user-visible action;
  // worst case is a previously skipped/snoozed prompt reappearing.
  useEffect(() => {
    invoke<UpdateStateJson>('get_update_state')
      .then((s) => { setSkipVersion(s.skip_version ?? ''); setSnoozeUntil(s.snooze_until ?? null); })
      .catch(() => {});
  }, []);

  // Progress events from the Rust installer.
  useEffect(() => {
    const un1 = listen<{ downloaded: number; total: number | null }>('update://progress', (e) => {
      const { downloaded, total } = e.payload;
      setProgress(total ? Math.min(1, downloaded / total) : 0);
    });
    const un2 = listen('update://finished', () => setProgress(1));
    return () => { un1.then((f) => f()); un2.then((f) => f()); };
  }, []);

  const check = useCallback(async (manual = false) => {
    setForced(manual);
    setStatus('checking');
    const server = isAndroid ? getPhoneServer() : null;
    const late = () => isAndroid && getPhoneServer() !== server;
    try {
      const onPhone = isAndroid ? await phoneRelease() : null;
      const info = isAndroid ? onPhone : await invoke<UpdateInfo | null>('check_for_update');
      if (late()) return;
      page.current = onPhone?.url ?? RELEASES_PAGE;
      if (info) { setLatest(info.version); setNotes(info.notes || ''); }
      else { setLatest(null); setNotes(''); }
      setDismissed(false);
      setInstallFailed(false);
      setChecked(true);
      setStatus('idle');
    } catch {
      if (late()) return;
      setStatus('error'); // no server / offline / old server without the endpoint — never crash
      // Toast only for a manual check (Settings > Check Now). The automatic
      // startup/6h check runs this same path with manual=false; a background
      // check failing (e.g. offline) must not interrupt the user — the
      // Settings screen already reflects status === 'error' inline.
      if (manual) notifyRef.current.error(tRef.current('notify:updateCheckFailed'));
    }
  }, []);

  // Auto-check: on startup (if auto_update) and every 6h while running. A phone
  // has nobody to ask until it is told its server.
  const server = usePhoneServer();
  // What another server offered is not for this one.
  const asked = useRef(server);
  useEffect(() => {
    if (asked.current === server) return;
    asked.current = server;
    page.current = RELEASES_PAGE;
    setLatest(null); setNotes(''); setChecked(false); setStatus('idle');
  }, [server]);
  useEffect(() => {
    if (!loaded || !settings.auto_update || (isAndroid && !server)) return;
    void check();
    const id = setInterval(() => { void check(); }, SIX_HOURS);
    return () => clearInterval(id);
  }, [loaded, settings.auto_update, check, server]);

  const install = useCallback(async () => {
    if (isAndroid) return;
    setStatus('downloading'); setProgress(0); setInstallFailed(false);
    try { await invoke('download_and_install_update'); /* app relaunches */ }
    catch { setStatus('idle'); setInstallFailed(true); }
  }, []);

  const openDownloadPage = useCallback(async () => {
    try { await open(page.current); } catch { /* ignore */ }
  }, []);

  const persist = useCallback(async (patch: UpdateStateJson) => {
    const next = { skip_version: skipVersion, snooze_until: snoozeUntil, ...patch };
    setSkipVersion(next.skip_version ?? ''); setSnoozeUntil(next.snooze_until ?? null);
    try { await invoke('save_update_state', { state: next }); } catch { /* ignore */ }
    setDismissed(true);
    setForced(false);
  }, [skipVersion, snoozeUntil]);

  const snooze = useCallback(() => persist({ snooze_until: Date.now() + 24 * 60 * 60 * 1000 }), [persist]);
  const skip = useCallback(() => persist({ skip_version: latest ?? '' }), [persist, latest]);
  const dismiss = useCallback(() => { setDismissed(true); setForced(false); }, []);

  const available = !!current && !!latest && cmpVer(latest, current) > 0;
  const promptOpen = !dismissed && !isAndroid && (forced ? available : shouldPrompt({
    current, latest, skipVersion, snoozeUntil, now: Date.now(),
  }));

  const value: UpdateValue = {
    current, latest, notes, status, progress, available, promptOpen, isAndroid, checked, installFailed,
    check, install, openDownloadPage, snooze, skip, dismiss,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useUpdate(): UpdateValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useUpdate must be used within an UpdateProvider');
  return ctx;
}
