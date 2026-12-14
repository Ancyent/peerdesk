import { styleOnce } from '@pd/ui';

/* The settings window around its groups of rows. */
const CSS = `
[data-pd-settings] { display: flex; flex-direction: column; height: 100%; font-size: 13px; line-height: 1.45; color: var(--text-1); background: var(--bg-base); }
[data-pd-settings] :is(h1, h2, p) { margin: 0; }
[data-pd-settings-top] { display: grid; grid-template-columns: 1fr auto 1fr; flex: none; align-items: start; gap: 8px; padding: 10px 12px; background: var(--bg-sidebar); border-bottom: 1px solid var(--border-dim); }
[data-pd-settings-top] > div { display: flex; align-items: center; gap: 6px; }
[data-pd-settings-top] h1 { font-size: 14px; font-weight: 600; }
[data-pd-settings-tabs] { display: flex; gap: 4px; min-width: 0; }
[data-pd-settings-tabs] > button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; min-width: 84px; height: 56px; padding: 0 10px; font: inherit; color: var(--text-2); background: transparent; border: 0; border-radius: 10px; cursor: pointer; }
[data-pd-settings-tabs] > button:hover { color: var(--text-1); background: var(--bg-hover); }
[data-pd-settings-tabs] > button[aria-current='page'] { font-weight: 600; color: var(--accent); background: var(--bg-active); }
[data-pd-settings-body] { flex: 1; min-height: 0; overflow-y: auto; }
[data-pd-settings-page] { display: flex; flex-direction: column; gap: 20px; box-sizing: border-box; width: 100%; max-width: 760px; margin: 0 auto; padding: 24px 32px 48px; }


[data-pd-set-table] { width: 100%; border-collapse: collapse; table-layout: fixed; }
[data-pd-set-table] :is(th, td) { padding: 10px 8px 10px 0; text-align: left; font-weight: 400; vertical-align: middle; border-top: 1px solid var(--border-dim); }
[data-pd-set-table] thead th { vertical-align: top; font-weight: 600; border-top: 0; }
[data-pd-set-table] thead small { display: block; font-size: 12px; font-weight: 400; color: var(--text-2); }
[data-pd-set-table] tbody small { display: block; font-size: 13px; color: var(--text-2); }
[data-pd-set-table] td > * { vertical-align: middle; }
[data-pd-set-table] tr > :first-child { width: 42%; padding-left: 16px; }
[data-pd-set-now] { display: inline-block; margin-top: 3px; padding: 0 7px; font-size: 11px; font-weight: 600; color: var(--accent-ink); background: var(--accent); border-radius: 999px; }

@media (max-width: 700px) {
  [data-pd-settings-top] { grid-template-columns: 1fr; }
  [data-pd-settings-tabs] { overflow-x: auto; }
  [data-pd-settings-tabs] > button { flex: 1 0 auto; min-width: 64px; }
  [data-pd-settings-page] { padding: 16px 12px 32px; }
}
`;

export function useSettingsStyles() {
  styleOnce('pd-desktop-settings', CSS);
}
