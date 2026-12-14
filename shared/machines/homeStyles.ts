import { styleOnce } from '../ui/styleOnce';

/* The main window's layout and the few controls that are not buttons from the
 * kit. Attribute hooks, like the rest of the app; state is read from ARIA
 * attributes so what is drawn and what is announced cannot disagree.
 *
 * Colours come only from the theme tokens: an uploaded theme restyles this. */
const CSS = `
[data-pd-home] { position: relative; display: flex; flex: 1; min-height: 0; background: var(--bg-base); font-size: 13px; line-height: 1.45; }
[data-pd-home] :is(h1, h2, p, dl, dd) { margin: 0; }
[data-pd-home-side] { display: flex; flex-direction: column; flex: none; width: 256px; min-height: 0; padding: 12px; background: var(--bg-sidebar); border-right: 1px solid var(--border-dim); }
[data-pd-home-main] { flex: 1; min-width: 0; overflow-y: auto; }
[data-pd-home-body] { display: flex; flex-direction: column; gap: 24px; max-width: 980px; padding: 24px 36px 48px; }
[data-pd-home-body][hidden] { display: none; }

[data-pd-panel] { display: flex; flex-direction: column; flex: none; gap: 8px; margin-bottom: 14px; padding: 10px 12px 12px; border-radius: var(--radius); background: var(--bg-surface); box-shadow: 0 0 0 1px var(--border-dim); }
[data-pd-select] { height: 30px; max-width: 150px; padding: 0 6px; font: inherit; font-weight: 500; color: var(--text-1); background: var(--bg-hover); border: 1px solid var(--border-dim); border-radius: 8px; cursor: pointer; }
[data-pd-select] option { color: var(--text-1); background: var(--bg-surface); }

[data-pd-link] { padding: 3px 6px; font: inherit; font-weight: 500; color: var(--accent); background: transparent; border: 0; border-radius: 6px; cursor: pointer; }
[data-pd-held] { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font: inherit; font-weight: 500; text-align: left; color: var(--yellow); background: color-mix(in srgb, var(--yellow) 13%, transparent); border: 0; border-radius: 9px; cursor: pointer; }
[data-pd-visitor] { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 10px; border-radius: 9px; background: color-mix(in srgb, var(--accent) 14%, transparent); }
[data-pd-visitor] > span { flex: 1; min-width: 0; }
[data-pd-visitor] > span > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

[data-pd-link]:hover { background: var(--bg-hover); }

[data-pd-nav-list] { flex: 1 1 0; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
[data-pd-nav-item] { box-sizing: border-box; text-decoration: none; display: flex; flex: none; align-items: center; gap: 9px; width: 100%; height: 32px; padding: 0 10px; font: inherit; color: var(--text-1); text-align: left; background: transparent; border: 0; border-radius: 8px; cursor: pointer; }
[data-pd-nav-item] > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-nav-item] > small { font-size: 12px; color: var(--text-3); font-variant-numeric: tabular-nums; }
[data-pd-nav-item]:hover { background: var(--bg-hover); }
[data-pd-nav-item]:is([aria-current='true'], [aria-current='page']) { background: var(--bg-active); font-weight: 600; }
[data-pd-nav-item]:is([aria-current='true'], [aria-current='page']) > svg { color: var(--accent); }
[data-pd-nav-item]:focus-visible { outline-offset: -2px !important; }

[data-pd-place] { display: flex; flex: none; align-items: center; }
[data-pd-place] > [data-pd-nav-item] { flex: 1; width: auto; min-width: 0; padding-left: 6px; }
[data-pd-twist] { display: grid; flex: none; place-items: center; width: 20px; height: 32px; padding: 0; color: var(--text-3); background: transparent; border: 0; border-radius: 6px; }
button[data-pd-twist] { cursor: pointer; }
button[data-pd-twist]:hover { color: var(--text-1); background: var(--bg-hover); }
[data-pd-twist][aria-expanded='true'] > svg { transform: rotate(90deg); }
[data-pd-twist]:focus-visible { outline-offset: -2px !important; }

[data-pd-home-foot] { display: flex; flex: none; align-items: center; gap: 8px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border-dim); }

[data-pd-find] { display: flex; align-items: center; gap: 12px; height: 54px; padding: 0 8px 0 16px; color: var(--text-3); background: var(--bg-surface); border: 1px solid var(--border-dim); border-radius: 14px; }
[data-pd-find]:focus-within { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
[data-pd-find] input { flex: 1; min-width: 0; height: 100%; padding: 0; font: inherit; font-size: 17px; color: var(--text-1); background: transparent; border: 0; outline: none !important; }
[data-pd-find] input::placeholder { color: var(--text-3); opacity: 1; }

[data-pd-table] { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
[data-pd-table] thead th { padding: 8px 8px 8px 0; text-align: left; font-size: 12px; font-weight: 500; color: var(--text-3); border-bottom: 1px solid var(--border-dim); }
[data-pd-table] :is(tbody th, tbody td) { height: 58px; padding: 0 16px 0 0; text-align: left; font-weight: 400; color: var(--text-2); border-bottom: 1px solid var(--border-dim); overflow: hidden; text-overflow: ellipsis; }
[data-pd-table] tbody tr:last-child > * { border-bottom: 0; }
[data-pd-table] td > small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: var(--text-3); }
[data-pd-newer] { display: block; font-size: 12px; color: var(--yellow) !important; }
[data-pd-host-table] tbody td { height: 46px; font-variant-numeric: tabular-nums; }
[data-pd-host-table] small { font-size: 12px; color: var(--text-3); }
[data-pd-host-for] { width: 90px; }
[data-pd-state] { width: 150px; }
[data-pd-state-small] { display: none; }
[data-pd-row-icon] { display: flex; color: var(--text-3); }
[data-pd-row-name] { display: block; min-width: 0; padding: 4px 6px; margin-left: -6px; font: inherit; color: var(--text-1); text-align: left; background: transparent; border: 0; border-radius: 7px; cursor: pointer; }
[data-pd-row-name]:hover { background: var(--bg-hover); }
[data-pd-row-name] > span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-row-name]:focus-visible { outline-offset: -2px !important; }

[data-pd-details] { display: flex; flex-direction: column; flex: none; gap: 18px; width: 300px; padding: 18px 20px 20px; overflow-y: auto; background: var(--bg-base); border-left: 1px solid var(--border-dim); }
/* Focus lands on the panel so the keyboard continues there; it is not a
   control, so it draws no ring of its own. */
[data-pd-details]:focus-visible { outline: none !important; }
[data-pd-details] dl > div { display: flex; padding: 8px 0; border-bottom: 1px solid var(--border-dim); }
[data-pd-details] dt { flex: none; width: 96px; color: var(--text-3); }
[data-pd-details] dd { min-width: 0; color: var(--text-1); overflow-wrap: anywhere; }

[data-pd-edit] { display: flex; flex-direction: column; gap: 14px; }
[data-pd-edit] label { display: block; margin-bottom: 6px; font-weight: 500; color: var(--text-1); }
[data-pd-edit] > div > p { margin-top: 6px; font-size: 12px; color: var(--text-3); }
[data-pd-options] { display: flex; flex-direction: column; }
[data-pd-options] > div { display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 10px 0; border-bottom: 1px solid var(--border-dim); }
[data-pd-options] > div > span { flex: 1; min-width: 0; color: var(--text-2); }
[data-pd-options] strong { display: block; font-weight: 500; color: var(--text-1); }

[data-pd-home][data-details] [data-pd-optional] { display: none; }
@media (max-width: 1080px) {
  [data-pd-optional] { display: none; }
}
/* Beside the list the details would leave no room for names, at the default
   window size too. */
@media (max-width: 1080px) {
  [data-pd-details] { position: absolute; inset: 0 0 0 auto; box-shadow: -18px 0 40px -18px rgb(0 0 0 / 0.5); }
}
/* Only a browser gets this narrow: the state moves under the name. */
@media (max-width: 620px) {
  [data-pd-home-body] { padding: 18px 16px 32px; }
  [data-pd-table] [data-pd-state] { display: none; }
  [data-pd-state-small] { display: flex; padding: 0 0 8px 33px; }
  [data-pd-details] { box-sizing: border-box; width: 100%; }
}
`;

export function useHomeStyles() {
  styleOnce('pd-desktop-home', CSS);
}

/** Text a screen reader needs and the eye does not. */
export const HIDDEN_TEXT = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
  overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
} as const;
