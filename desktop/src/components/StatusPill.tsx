import type { ReactNode } from 'react';
import type { AgentStatus } from '../types';

export type PillTone = 'ok' | 'warn' | 'bad' | 'accent';

const TONES: Record<PillTone, { background: string; color: string }> = {
  ok: { background: 'var(--green-bg)', color: 'var(--green)' },
  warn: { background: 'color-mix(in srgb, var(--yellow) 14%, transparent)', color: 'var(--yellow)' },
  bad: { background: 'var(--red-bg)', color: 'var(--red)' },
  accent: { background: 'color-mix(in srgb, var(--accent) 12%, transparent)', color: 'var(--accent)' },
};

/** How a server approval state reads at a glance: denied is bad, pending is a
 *  warning, approved and standalone are fine. */
export function approvalTone(status: AgentStatus['approval_status']): PillTone {
  if (status === 'denied') return 'bad';
  if (status === 'pending') return 'warn';
  return 'ok';
}

interface Props {
  tone: PillTone;
  children: ReactNode;
  /** Prefix a status dot. */
  dot?: boolean;
}

/** Small rounded status badge, shared by the home screen and the Network page. */
export function StatusPill({ tone, children, dot = false }: Props) {
  return (
    <span
      data-tone={tone}
      style={{
        display: 'inline-block', padding: '3px 9px', borderRadius: 12,
        fontSize: 10, fontWeight: 600, ...TONES[tone],
      }}
    >
      {dot && <span aria-hidden>● </span>}
      {children}
    </span>
  );
}
