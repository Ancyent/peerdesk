import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import type { useAuth } from '../auth/AuthContext';
import type { useMachineList } from '../machines/MachinesContext';
import type { SessionState } from '../types';
import type { SessionPrefs } from './prefs';

/* A session window has no account of its own. Two windows renewing the same
 * sign-in would invalidate each other's, so the main window keeps it, and the
 * session windows ask: what changes is sent to them, what needs the server is
 * done for them. The main window lives for as long as any of them does. */

const PREFIX = 'session-';
export const sessionOf = (label: string) => (label.startsWith(PREFIX) ? label.slice(PREFIX.length) : null);
const labelOf = (peerId: string) => PREFIX + peerId;

type Auth = ReturnType<typeof useAuth>;
type Machines = ReturnType<typeof useMachineList>;

/** What a session window shows of the main one's state. */
export interface Shared {
  user: Auth['user'];
  accessToken: string | null;
  machines: Machines['machines'];
  signalingUrl: string;
  language: string;
  toolbarPosition: string;
  prefs: SessionPrefs;
}

/** What the main window does for the others. */
export interface Services {
  ensureFreshToken: Auth['ensureFreshToken'];
  connectTicket: Auth['connectTicket'];
  iceServers: Machines['iceServers'];
  savedPassword: Machines['savedPassword'];
  savePassword: Machines['savePassword'];
  forgetPassword: Machines['forgetPassword'];
  /** Signing in happens in the main window. */
  signIn: () => Promise<void>;
  report: (peerId: string, state: SessionState) => Promise<void>;
}
type Call = { from: string; id: number; fn: keyof Services | 'hello'; args: unknown[] };
type Answer = { id: number; value?: unknown; error?: string };

/** `to`: this window's label. Without it Tauri delivers what was sent to any
 *  window, other sessions' tickets and passwords included. */
function subscribe<P>(event: string, to: string, on: (payload: P) => void): () => void {
  let gone = false;
  let stop: (() => void) | undefined;
  listen<P>(event, e => on(e.payload), { target: to })
    .then((unlisten) => { if (gone) unlisten(); else stop = unlisten; })
    .catch(() => {});
  return () => { gone = true; stop?.(); };
}

/** The main window's end. */
export function useServeSessions(open: string[], shared: Shared, services: Services, onClosed: (peerId: string) => void) {
  const now = useRef({ shared, services, onClosed });
  now.current = { shared, services, onClosed };

  useEffect(() => {
    const stops = [
      subscribe<Call>('session-call', 'main', ({ from, id, fn, args }) => {
        if (sessionOf(from) === null) return;
        const { shared: s, services: all } = now.current;
        const answer = (a: Omit<Answer, 'id'>) => { emitTo(from, 'session-answer', { id, ...a }).catch(() => {}); };
        if (fn === 'hello') { answer({ value: s }); return; }
        if (!Object.keys(all).includes(fn)) { answer({ error: `unknown: ${fn}` }); return; }
        Promise.resolve()
          .then(() => (all[fn] as (...a: unknown[]) => Promise<unknown>)(...args))
          .then(value => answer({ value }), e => answer({ error: e instanceof Error ? e.message : String(e) }));
      }),
      subscribe<string>('session-closed', 'main', id => now.current.onClosed(id)),
    ];
    return () => stops.forEach(stop => stop());
  }, []);

  const text = JSON.stringify(shared);
  const windows = open.join(' ');
  useEffect(() => {
    for (const id of windows.split(' ').filter(Boolean)) emitTo(labelOf(id), 'session-shared', JSON.parse(text)).catch(() => {});
  }, [text, windows]);
}

export const openSessionWindow = (peerId: string, title: string) => invoke('open_session_window', { peerId, title });

/** Past this the main window is not going to answer. */
export const CALL_TIMEOUT_MS = 20_000;

/** A session window's end. Null until the main window answered. */
export function useMainWindow(label: string): { shared: Shared | null; services: Services } {
  const [shared, setShared] = useState<Shared | null>(null);
  const waiting = useRef(new Map<number, (a: Answer) => void>());
  const last = useRef(0);

  const call = useMemo(() => (fn: Call['fn'], ...args: unknown[]) => new Promise<unknown>((resolve, reject) => {
    const id = ++last.current;
    const timer = setTimeout(() => { waiting.current.delete(id); reject(new Error(`no answer: ${fn}`)); }, CALL_TIMEOUT_MS);
    waiting.current.set(id, (a) => {
      clearTimeout(timer);
      waiting.current.delete(id);
      if (a.error !== undefined) reject(new Error(a.error)); else resolve(a.value);
    });
    emitTo('main', 'session-call', { from: label, id, fn, args } satisfies Call).catch(reject);
  }), [label]);

  useEffect(() => {
    let gone = false;
    let heard = false;
    const stops = [
      subscribe<Answer>('session-answer', label, a => waiting.current.get(a.id)?.(a)),
      subscribe<Shared>('session-shared', label, (s) => { heard = true; setShared(s); }),
    ];
    // Asked again until answered: the first question can leave before this
    // window listens for the answer, or before the main one listens at all.
    const ask = () => {
      if (gone || heard) return;
      call('hello').then((s) => { if (!gone && !heard) { heard = true; setShared(s as Shared); } }).catch(() => {});
    };
    ask();
    const timer = setInterval(() => { if (heard) clearInterval(timer); else ask(); }, 300);
    return () => { gone = true; clearInterval(timer); stops.forEach(stop => stop()); };
  }, [call, label]);

  const services = useMemo<Services>(() => ({
    // Neither may fail: a connection goes on without a name then.
    ensureFreshToken: () => call('ensureFreshToken').then(v => v as string | null, () => null),
    connectTicket: (token, id) => call('connectTicket', token, id).then(v => (v as string | null) ?? undefined, () => undefined),
    iceServers: () => call('iceServers') as ReturnType<Services['iceServers']>,
    savedPassword: id => call('savedPassword', id) as Promise<string | null>,
    savePassword: async (id, password) => { await call('savePassword', id, password); },
    forgetPassword: async (id) => { await call('forgetPassword', id); },
    signIn: async () => { await call('signIn'); },
    report: async (id, state) => { await call('report', id, state); },
  }), [call]);

  return { shared, services };
}
