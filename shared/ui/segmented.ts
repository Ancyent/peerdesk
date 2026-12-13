import { styleOnce } from './styleOnce';

/* One of a few, all in sight. The chosen one is read from ARIA. */
const CSS = `
[data-pd-seg] { display: flex; flex: none; gap: 2px; padding: 2px; background: var(--bg-hover); border-radius: 9px; }
[data-pd-seg] > button { flex: 1; height: 28px; padding: 0 12px; font: inherit; white-space: nowrap; color: var(--text-2); background: transparent; border: 0; border-radius: 7px; cursor: pointer; }
[data-pd-seg] > button:hover { color: var(--text-1); }
[data-pd-seg] > button:is([aria-pressed='true'], [aria-checked='true']) { font-weight: 600; color: var(--text-1); background: var(--bg-surface); box-shadow: 0 1px 3px rgb(0 0 0 / 0.3); }
[data-pd-seg] > button:disabled { opacity: 0.45; cursor: default; }
[data-pd-seg] > button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
`;

export function useSegmentedStyles() {
  styleOnce('pd-segmented', CSS);
}
