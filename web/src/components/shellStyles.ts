import { styleOnce } from '@pd/ui';
import { useHomeStyles } from '@pd/machines';

/* The frame around every page. The menu's entries are the desktop app's
 * ([data-pd-nav-item], shared/machines); this adds what only a web page has:
 * the rail it folds into, the account menu and the page body. */
const CSS = `
[data-pd-shell-side] { display: flex; flex-direction: column; box-sizing: border-box; width: 100%; height: 100%; padding: 12px; overflow: hidden; font-size: 13px; line-height: 1.45; color: var(--text-1); border-right: 1px solid var(--border-dim); }
[data-pd-shell-brand] { display: flex; flex: none; align-items: center; gap: 10px; min-height: 36px; padding: 0 0 12px 6px; }
[data-pd-shell-brand] > strong { flex: 1; min-width: 0; font-size: 16px; font-weight: 700; letter-spacing: -0.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-shell-side] h2 { margin: 0; padding: 14px 10px 6px; font-size: 12px; font-weight: 600; color: var(--text-3); }
[data-pd-shell-side] [data-pd-select] { box-sizing: border-box; flex: none; width: 100%; max-width: none; margin-bottom: 10px; }
[data-pd-nav-item][data-due] > small { padding: 1px 7px; font-weight: 600; color: var(--yellow); background: color-mix(in srgb, var(--yellow) 16%, transparent); border-radius: 9px; }
[data-pd-shell-foot] { position: relative; display: flex; flex: none; align-items: center; gap: 4px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border-dim); }
[data-pd-me] { display: flex; flex: 1; align-items: center; gap: 10px; min-width: 0; padding: 6px 8px; font: inherit; color: inherit; text-align: left; background: transparent; border: 0; border-radius: 8px; cursor: pointer; }
[data-pd-me]:hover, [data-pd-me][aria-expanded='true'] { background: var(--bg-hover); }
[data-pd-me] > span:first-child { display: grid; flex: none; place-items: center; width: 28px; height: 28px; font-size: 12px; font-weight: 700; color: var(--accent-ink); background: var(--accent); border-radius: 50%; }
[data-pd-me] > span:last-child { min-width: 0; }
[data-pd-me] > span:last-child > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-me] small { font-size: 12px; color: var(--text-3); }
[data-pd-me-menu] { position: absolute; z-index: 100; bottom: calc(100% + 4px); left: 0; box-sizing: border-box; min-width: 200px; max-width: 300px; padding: 5px; background: var(--bg-surface); border: 1px solid var(--border-dim); border-radius: 12px; box-shadow: 0 18px 50px -8px rgb(0 0 0 / 0.45); }
[data-pd-me-menu] > button { display: flex; align-items: center; gap: 10px; width: 100%; height: 34px; padding: 0 10px; font: inherit; color: var(--text-1); text-align: left; background: transparent; border: 0; border-radius: 8px; cursor: pointer; }
[data-pd-me-menu] > button:is(:hover, :focus-visible) { background: var(--bg-hover); }
[data-pd-shell-side] :is([data-pd-me], [data-pd-me-menu] > button):focus-visible { outline-offset: -2px; }

[data-pd-shell-side][data-rail] { padding: 12px 10px; overflow: visible; }
[data-pd-shell-side][data-rail] [data-pd-shell-brand] { flex-direction: column; padding-left: 0; }
[data-pd-shell-side][data-rail] :is([data-pd-shell-brand] > strong, [data-pd-nav-item] > :is(span, small), [data-pd-me] > span:last-child, [data-pd-nav-list] h2) { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
[data-pd-shell-side][data-rail] [data-pd-nav-item] { position: relative; justify-content: center; padding: 0; }
[data-pd-shell-side][data-rail] [data-pd-nav-item][data-due]::after { content: ''; position: absolute; top: 5px; right: 8px; width: 7px; height: 7px; background: var(--yellow); border-radius: 50%; }
[data-pd-shell-side][data-rail] [data-pd-nav-list] > hr { display: block; }
[data-pd-nav-list] > hr { display: none; flex: none; width: 24px; height: 1px; margin: 8px auto; background: var(--border-dim); border: 0; }
[data-pd-shell-side][data-rail] [data-pd-shell-foot] { justify-content: center; }
[data-pd-shell-side][data-rail] [data-pd-me] { flex: none; padding: 6px; }
[data-pd-shell-side][data-rail] [data-pd-shell-foot] > a { display: none; }

[data-pd-page] { display: flex; flex-direction: column; gap: 24px; box-sizing: border-box; width: 100%; max-width: 980px; padding: 24px 36px 48px; font-size: 13px; line-height: 1.45; color: var(--text-1); }
[data-pd-page] :is(h1, h2, h3, p, dl, dd, ul, ol) { margin: 0; }
[data-pd-page] h2 { font-size: 15px; font-weight: 600; }
/* A field and what goes with it on one line, wrapping on a narrow screen. */
[data-pd-form-row] { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 14px 16px; }
[data-pd-form-row] > :first-child { flex: 1 1 260px; min-width: 0; }
[data-pd-tag] { margin-left: 8px; padding: 1px 7px; font-size: 12px; font-weight: 500; color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, transparent); border-radius: 9px; }
[data-pd-download] { display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px; font-weight: 550; color: var(--text-1); text-decoration: none; background: var(--bg-hover); border: 1px solid var(--border-dim); border-radius: 9px; }
[data-pd-download]:hover { background: var(--bg-active); }
h1:focus { outline: none; }
/* By the room the list has, not the window: a tree can stand beside it. */
[data-pd-home-main] { container-type: inline-size; }
@container (max-width: 860px) { [data-pd-optional] { display: none; } }
[data-pd-search] { box-sizing: border-box; flex: 0 1 280px; height: 36px; padding: 0 12px; font: inherit; color: var(--text-1); background: var(--bg-surface); border: 1px solid var(--border-dim); border-radius: 9px; }
[data-pd-search]::placeholder { color: var(--text-3); opacity: 1; }
@media (max-width: 720px) {
  [data-pd-page] { padding: 18px 16px 32px; }
  [data-pd-search] { flex: 1 1 100%; font-size: 16px; }
  [data-pd-find] input { font-size: 16px; }
}
`;

export function useShellStyles() {
  useHomeStyles();
  styleOnce('pd-web-shell', CSS);
}
