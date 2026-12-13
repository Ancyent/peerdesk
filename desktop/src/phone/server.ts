/** The server a phone talks to. A desktop app has it in its host's config; a
 *  phone hosts nothing, so the person types it once and the app keeps it. */
import { useSyncExternalStore } from 'react';
import { clearRecents } from '../lib/recents';

const KEPT = 'pd-server';
const listeners = new Set<() => void>();

export function onPhoneServer(changed: () => void): () => void {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

export function getPhoneServer(): string | null {
  try { return localStorage.getItem(KEPT); } catch { return null; }
}

export function setPhoneServer(url: string): void {
  // Machines used there mean nothing on another server.
  if (getPhoneServer() !== url) clearRecents();
  try { localStorage.setItem(KEPT, url); } catch { /* asked again next time */ }
  listeners.forEach(l => l());
}

export function usePhoneServer(): string | null {
  return useSyncExternalStore(onPhoneServer, getPhoneServer);
}

/** As people read it. */
export const serverName = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** The address out of what people type or paste: a bare name, a page of the web
 *  app, or the setup link an administrator sends. Null when it is none. */
export function readServer(typed: string): string | null {
  let text = typed.trim();
  if (/^peerdesk:/i.test(text)) text = new URLSearchParams(text.slice(text.indexOf('?') + 1)).get('server')?.trim() ?? '';
  if (!text || /\s/.test(text)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    return /^https?:$/.test(url.protocol) && url.hostname ? url.origin : null;
  } catch {
    return null;
  }
}

const TIMEOUT_MS = 10_000;

/** Whether a PeerDesk server answers there. Some other site says yes to any
 *  address, so what it says counts too. */
export async function isPeerDeskServer(url: string): Promise<boolean> {
  const abort = new AbortController();
  const limit = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${url}/api/health`, { signal: abort.signal, cache: 'no-store' });
    return res.ok && (await res.json() as { status?: string }).status === 'ok';
  } catch {
    return false;
  } finally {
    clearTimeout(limit);
  }
}
