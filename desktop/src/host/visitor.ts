import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** Whoever is connected to this machine now. Mirrors `Visitor` in
 *  agent/src/session_gate.rs. */
export interface Visitor {
  remote_ip: string;
  /** The account's name, when they are signed in. */
  name: string | null;
  /** Unix seconds. */
  since: number;
  /** The settings let them use the mouse and keyboard. */
  control: boolean;
  /** The person here holds the mouse and keyboard back for now. */
  paused: boolean;
}

/** One row of the list of past connections: `Entry` in agent/src/history.rs. */
export interface PastConnection {
  at: number;
  remote_ip: string;
  name: string | null;
  outcome: 'connected' | 'declined' | 'unanswered' | 'access_off' | 'screen_not_allowed';
  control: boolean;
  /** Null while it runs, and when it was cut short (a crash, a power cut). */
  seconds: number | null;
}

export const canControl = (v: Visitor) => v.control && !v.paused;

export function useVisitor(): Visitor | null {
  const [visitor, setVisitor] = useState<Visitor | null>(null);
  useEffect(() => {
    let gone = false;
    let told = false;
    let stop: (() => void) | undefined;
    listen<Visitor | null>('visitor', (e) => { told = true; setVisitor(e.payload ?? null); })
      .then((unlisten) => { if (gone) unlisten(); else stop = unlisten; })
      .catch(() => {});
    // An event that came meanwhile is newer than this answer.
    invoke<Visitor | null>('get_visitor')
      .then((v) => { if (!gone && !told) setVisitor(v?.remote_ip ? v : null); })
      .catch(() => {});
    return () => { gone = true; stop?.(); };
  }, []);
  return visitor;
}

export const endVisitorSession = () => invoke('end_visitor_session');
export const pauseVisitor = (paused: boolean) => invoke('set_visitor_paused', { paused });

/** The time now in Unix seconds, kept up to date while `running`. */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now() / 1000);
    tick();
    const timer = setInterval(tick, 10_000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

type T = (key: string, options?: Record<string, unknown>) => string;

/** "12 min", "1 h 5 min". */
export function formatDuration(seconds: number, t: T): string {
  const minutes = Math.floor(Math.max(0, seconds) / 60);
  if (minutes < 1) return t('home:duration.short');
  if (minutes < 60) return t('home:duration.minutes', { m: minutes });
  return t('home:duration.hours', { h: Math.floor(minutes / 60), m: minutes % 60 });
}

/** "Today, 09:14", "Yesterday, 16:40", "12 Dec, 11:02". */
export function formatWhen(at: number, language: string, now = new Date()): string {
  const date = new Date(at * 1000);
  const time = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit' }).format(date);
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (days === 0 || days === 1) {
    const word = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-days, 'day');
    return `${word.charAt(0).toLocaleUpperCase(language)}${word.slice(1)}, ${time}`;
  }
  const day = new Intl.DateTimeFormat(language, {
    day: 'numeric', month: 'short', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  }).format(date);
  return `${day}, ${time}`;
}
