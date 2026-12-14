import { useEffect, useMemo, useRef, useState } from 'react';

/** Waits between full attempts; the last one repeats. The first comes at once. */
export const RETRY_DELAYS_MS = [0, 1_000, 2_000, 4_000, 8_000, 15_000];
/** No new attempt starts later than this after the link was lost. */
export const GIVE_UP_MS = 120_000;
/** How long a new offer on the old link may take. */
export const REOFFER_MS = 10_000;
/** The same, right after the network came back: it has to be quick or not at
 *  all, since the link to the server may not have survived. */
export const REOFFER_ONLINE_MS = 5_000;
/** How long a new request may go without any answer. The viewer makes this
 *  longer, with `expect`, once the host may be asking someone to accept. */
export const REJOIN_MS = 15_000;

export type ReconnectPhase = 'idle' | 'trying' | 'gaveUp';

export interface ReconnectSteps {
  /** Send a new offer over the link to the server that is still there. The host
   *  starts a fresh connection for it without asking anyone again. Returns
   *  false when there is no such link. */
  reoffer: () => boolean;
  /** Ask to connect from the beginning: password, access, and whoever has to
   *  accept on the host. */
  rejoin: () => void;
}

/** Brings a lost session back.
 *
 *  It only knows when to try and when to stop. The viewer reports what
 *  happened: `failed` for something worth another try, `stop` for an answer
 *  that another try cannot change (declined, taken over, wrong password). */
export class Reconnector {
  private phase: ReconnectPhase = 'idle';
  private attempt = 0;
  private since = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private readonly steps: ReconnectSteps;
  private readonly onPhase: (p: ReconnectPhase) => void;

  constructor(steps: ReconnectSteps, onPhase: (p: ReconnectPhase) => void = () => {}) {
    this.steps = steps;
    this.onPhase = onPhase;
  }

  get trying(): boolean { return this.phase === 'trying'; }

  /** The link went away. */
  lost(): void {
    if (this.trying) return;
    this.begin();
    if (this.steps.reoffer()) this.expect(REOFFER_MS);
    else this.rejoin();
  }

  /** This computer is on a network again: what was sent meanwhile went nowhere,
   *  and there is no reason to wait for the next turn. */
  online(): void {
    if (!this.trying) return;
    this.begin();
    if (this.steps.reoffer()) this.expect(REOFFER_ONLINE_MS);
    else this.rejoin();
  }

  /** Asked for by the user: start over, from the beginning. */
  retry(): void {
    this.begin();
    this.rejoin();
  }

  /** This attempt is over without a link. */
  failed(): void {
    if (!this.trying) return;
    this.clear();
    const wait = RETRY_DELAYS_MS[Math.min(this.attempt, RETRY_DELAYS_MS.length - 1)];
    if (Date.now() - this.since + wait > GIVE_UP_MS) { this.set('gaveUp'); return; }
    this.timer = setTimeout(() => this.rejoin(), wait);
  }

  /** The attempt made progress; give it `ms` more before calling it failed. */
  expect(ms: number): void {
    if (!this.trying) return;
    this.clear();
    this.timer = setTimeout(() => this.failed(), ms);
  }

  /** The link is there, or trying makes no sense any more. */
  stop(): void {
    this.clear();
    this.set('idle');
  }

  private begin(): void {
    this.clear();
    this.attempt = 0;
    this.since = Date.now();
    this.set('trying');
  }

  private rejoin(): void {
    this.attempt++;
    // Before the step: it may fail at once, and that must win.
    this.expect(REJOIN_MS);
    this.steps.rejoin();
  }

  private clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private set(p: ReconnectPhase): void {
    if (this.phase === p) return;
    this.phase = p;
    this.onPhase(p);
  }
}

/** A Reconnector that lives as long as the component, with its phase as state.
 *  The steps may change on every render; the latest ones are used. */
export function useReconnect(steps: ReconnectSteps): { phase: ReconnectPhase; reconnector: Reconnector } {
  const [phase, setPhase] = useState<ReconnectPhase>('idle');
  const latest = useRef(steps);
  latest.current = steps;
  const reconnector = useMemo(() => new Reconnector({
    reoffer: () => latest.current.reoffer(),
    rejoin: () => latest.current.rejoin(),
  }, setPhase), []);
  useEffect(() => {
    const online = () => reconnector.online();
    window.addEventListener('online', online);
    return () => { window.removeEventListener('online', online); reconnector.stop(); };
  }, [reconnector]);
  return { phase, reconnector };
}
