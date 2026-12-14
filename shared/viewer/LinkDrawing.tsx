import { SessionIcon } from './SessionIcon';

const LINES = {
  /** Not asked yet. */
  idle: { color: 'var(--text-3)', dash: '3 9', flow: false },
  trying: { color: 'var(--accent)', dash: '12 8', flow: true },
  lost: { color: 'var(--yellow)', dash: '12 8', flow: true },
  broken: { color: 'var(--text-3)', dash: null, flow: false },
} as const;

/** This computer, the other one, and what is between them. */
export function LinkDrawing({ state }: { state: keyof typeof LINES }) {
  const { color, dash, flow } = LINES[state];
  return (
    <div data-pd-link-drawing aria-hidden>
      <SessionIcon name="laptop" size={30} />
      <svg height="12" viewBox="0 0 260 12" preserveAspectRatio="none" style={{ color }}>
        {dash === null
          ? <path d="M2 6h96M162 6h96" stroke="currentColor" strokeWidth="3" fill="none" />
          : <line {...(flow ? { 'data-pd-link-flow': '' } : {})} x1="2" y1="6" x2="258" y2="6" stroke="currentColor" strokeWidth="3" strokeLinecap={flow ? 'butt' : 'round'} strokeDasharray={dash} />}
      </svg>
      <SessionIcon name="screen" size={30} />
    </div>
  );
}
