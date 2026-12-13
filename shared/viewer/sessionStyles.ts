import { styleOnce } from '../ui/styleOnce';

/* Connecting and the session, in both viewers. Attribute hooks, like the rest
 * of both apps; pressed, open and wrong are read from ARIA attributes, so what
 * is drawn and what is announced cannot disagree.
 *
 * Colours come only from the theme tokens: an uploaded theme restyles this. */
const CSS = `
[data-pd-sheet-page] { display: flex; flex-direction: column; gap: 22px; align-items: center; justify-content: center; flex: 1; min-width: 0; min-height: 100%; padding: 16px; box-sizing: border-box; background: var(--bg-base); }
[data-pd-sheet] { display: flex; flex-direction: column; gap: 18px; width: 420px; max-width: 100%; box-sizing: border-box; padding: 26px 26px 20px; font-size: 13px; line-height: 1.45; color: var(--text-1); background: var(--bg-surface); border: 1px solid var(--border-dim); border-radius: 14px; box-shadow: 0 18px 50px -12px rgb(0 0 0 / 0.45); }
[data-pd-sheet]:focus { outline: none !important; }
[data-pd-sheet] :is(h1, h2, p) { margin: 0; }
[data-pd-sheet] h1 { font-size: 17px; font-weight: 700; overflow-wrap: anywhere; }
[data-pd-sheet] p { color: var(--text-2); overflow-wrap: anywhere; }
[data-pd-sheet] label { font-weight: 500; }
[data-pd-sheet-brand] { font-size: 16px; font-weight: 700; color: var(--text-1); }
[data-pd-sheet-brand] img { display: block; height: 36px; max-width: 200px; object-fit: contain; }
[data-pd-sheet-field] { display: flex; flex-direction: column; gap: 6px; }
[data-pd-sheet-field] input { height: 38px; padding: 0 12px; box-sizing: border-box; width: 100%; font: inherit; font-size: 14px; color: var(--text-1); background: var(--bg-hover); border: 1px solid var(--border-dim); border-radius: 9px; }
[data-pd-sheet-field] input::placeholder { color: var(--text-3); opacity: 1; }
[data-pd-sheet-field] input:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
[data-pd-sheet-field] input[aria-invalid='true'] { border-color: var(--red); }
[data-pd-sheet] [data-pd-sheet-wrong] { color: var(--red); }
[data-pd-sheet-check] { display: flex; align-items: flex-start; gap: 9px; cursor: pointer; }
[data-pd-sheet-check] input { flex: none; width: 16px; height: 16px; margin: 1px 0 0; accent-color: var(--accent); }
[data-pd-sheet-check] small { display: block; font-size: 12px; font-weight: 400; color: var(--text-3); }
[data-pd-sheet-actions] { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }

[data-pd-link-drawing] { display: flex; align-items: center; gap: 10px; color: var(--text-1); }
[data-pd-link-drawing] > svg:nth-child(2) { flex: 1; min-width: 0; }
@keyframes pd-link-flow { to { stroke-dashoffset: -20; } }
[data-pd-link-flow] { animation: pd-link-flow 900ms linear infinite; }

[data-pd-notice-cover] { position: absolute; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center; padding: 16px; overflow: auto; background: rgb(8 12 15 / 0.62); }

[data-pd-bar] { position: relative; z-index: 25; display: flex; flex: none; align-items: center; font-size: 13px; line-height: 1.3; color: var(--text-1); background: var(--bg-surface); }
[data-pd-bar][data-vertical] { flex-direction: column; }
[data-pd-bar][data-position='top'] { border-bottom: 1px solid var(--border-dim); }
[data-pd-bar][data-position='bottom'] { border-top: 1px solid var(--border-dim); }
[data-pd-bar][data-position='left'] { border-right: 1px solid var(--border-dim); }
[data-pd-bar][data-position='right'] { border-left: 1px solid var(--border-dim); }
[data-pd-bar-row] { display: flex; flex: 1; align-items: center; gap: 6px; min-width: 0; min-height: 0; padding: 7px 6px 7px 12px; overflow: auto; scrollbar-width: none; }
[data-pd-bar-row]::-webkit-scrollbar { display: none; }
[data-pd-bar][data-vertical] [data-pd-bar-row] { flex-direction: column; padding: 10px 7px; }
[data-pd-bar-name] { flex: 1 1 60px; min-width: 60px; padding-left: 4px; }
[data-pd-bar-name] > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-bar-name] > strong { font-size: 14px; font-weight: 600; }
[data-pd-bar-name] > span { font-size: 12px; color: var(--text-2); }
[data-pd-bar] > [data-pd-bar-hang-up] { margin: 0 12px 0 0; }
[data-pd-bar][data-vertical] > [data-pd-bar-hang-up] { margin: 0 0 10px; }
[data-pd-bar-hang-up] > svg { display: none; }
[data-pd-bar][data-vertical] [data-pd-bar-hang-up] > svg { display: block; }
[data-pd-bar][data-vertical] [data-pd-bar-hang-up] > span { display: none; }

[data-pd-bar-btn] { position: relative; display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 7px; min-width: 34px; height: 34px; padding: 0 10px; box-sizing: border-box; font: inherit; font-weight: 500; white-space: nowrap; color: var(--text-1); background: transparent; border: 0; border-radius: 9px; cursor: pointer; }
[data-pd-bar-btn][data-icon] { padding: 0; width: 34px; }
[data-pd-bar-btn]:hover:not(:disabled) { background: var(--bg-hover); }
[data-pd-bar-btn]:is([aria-expanded='true'], [aria-pressed='true']) { color: var(--accent); background: color-mix(in srgb, var(--accent) 15%, transparent); }
[data-pd-bar-btn]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
[data-pd-bar-btn]:disabled { opacity: 0.45; cursor: default; }
[data-pd-bar-btn][data-danger] { color: var(--red); background: var(--red-bg); }
[data-pd-bar-btn][data-danger]:hover { background: color-mix(in srgb, var(--red) 24%, transparent); }
[data-pd-bar-dot] { position: absolute; top: 4px; right: 4px; width: 7px; height: 7px; border-radius: 50%; background: var(--yellow); }
[data-pd-bar-badge] { display: inline-flex; flex: none; align-items: center; gap: 7px; height: 30px; padding: 0 11px; font-weight: 500; white-space: nowrap; color: var(--yellow); background: color-mix(in srgb, var(--yellow) 14%, transparent); border-radius: 9px; }

[data-pd-seg] { display: flex; flex: none; gap: 2px; padding: 2px; background: var(--bg-hover); border-radius: 9px; }
[data-pd-seg] > button { flex: 1; height: 28px; padding: 0 12px; font: inherit; white-space: nowrap; color: var(--text-2); background: transparent; border: 0; border-radius: 7px; cursor: pointer; }
[data-pd-seg] > button:hover { color: var(--text-1); }
[data-pd-seg] > button[aria-pressed='true'] { font-weight: 600; color: var(--text-1); background: var(--bg-surface); box-shadow: 0 1px 3px rgb(0 0 0 / 0.3); }
[data-pd-seg] > button:disabled { opacity: 0.45; cursor: default; }
[data-pd-seg] > button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
[data-pd-bar][data-vertical] [data-pd-bar-row] [data-pd-seg] { flex-direction: column; }
[data-pd-bar][data-vertical] [data-pd-bar-row] [data-pd-seg] > button { flex: none; width: 30px; padding: 0; }

[data-pd-pop] { position: absolute; display: flex; flex-direction: column; gap: 14px; width: 318px; max-width: calc(100vw - 16px); max-height: calc(100vh - 80px); padding: 16px; box-sizing: border-box; overflow-y: auto; font-size: 13px; color: var(--text-1); background: var(--bg-surface); border: 1px solid var(--border-dim); border-radius: 14px; box-shadow: 0 18px 50px -8px rgb(0 0 0 / 0.55); }
[data-pd-pop]:focus, [data-pd-notice-cover] > :focus { outline: none !important; }
[data-pd-pop] p { margin: 0; color: var(--text-2); }
[data-pd-pop] [data-pd-pop-note] { padding: 4px 10px 0; font-size: 12px; }
[data-pd-pop] hr { width: 100%; margin: 0; border: 0; border-top: 1px solid var(--border-dim); }
[data-pd-pop] [data-pd-seg] > button { padding: 0 4px; }
[data-pd-pop-numbers] { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 0; font-variant-numeric: tabular-nums; }
[data-pd-pop-numbers] > div { display: flex; flex-direction: column-reverse; }
[data-pd-pop-numbers] dd { margin: 0; font-size: 19px; font-weight: 600; }
[data-pd-pop-numbers] dt { font-size: 12px; color: var(--text-2); }
[data-pd-pop-item] { display: flex; align-items: center; width: 100%; height: 34px; padding: 0 10px; font: inherit; text-align: left; color: var(--text-1); background: transparent; border: 0; border-radius: 8px; cursor: pointer; }
[data-pd-pop-item]:hover:not(:disabled) { background: var(--bg-hover); }
[data-pd-pop-item]:disabled { opacity: 0.45; cursor: default; }
[data-pd-pop-item]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
[data-pd-pop-fields] { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
[data-pd-pop-fields] label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: var(--text-2); }
[data-pd-pop-fields] input { height: 32px; padding: 0 9px; box-sizing: border-box; width: 100%; font: inherit; font-size: 13px; color: var(--text-1); background: var(--bg-hover); border: 1px solid var(--border-dim); border-radius: 8px; }

[data-pd-switch] { display: flex; align-items: center; gap: 12px; width: 100%; padding: 2px 0; font: inherit; text-align: left; color: var(--text-1); background: none; border: 0; border-radius: 7px; cursor: pointer; }
[data-pd-switch] > span:first-child { flex: 1; }
[data-pd-switch] small { display: block; font-size: 12px; color: var(--text-2); }
[data-pd-switch] > i { position: relative; flex: none; width: 36px; height: 21px; box-sizing: border-box; background: var(--bg-hover); border: 1px solid var(--text-3); border-radius: 11px; transition: background-color 140ms ease-out; }
[data-pd-switch] > i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 15px; height: 15px; background: var(--text-2); border-radius: 50%; transition: transform 140ms ease-out; }
[data-pd-switch][aria-checked='true'] > i { background: var(--accent); border-color: var(--accent); }
[data-pd-switch][aria-checked='true'] > i::after { background: var(--accent-ink); transform: translateX(15px); }
[data-pd-switch]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

/* Over the remote screen, whose pixels can be anything: its own dark ground. */
[data-pd-full-pill] { position: absolute; top: 10px; left: 50%; z-index: 24; display: flex; align-items: center; gap: 4px; max-width: calc(100% - 20px); box-sizing: border-box; padding: 4px; transform: translateX(-50%); font-size: 13px; color: #eef2f4; background: rgb(12 16 20 / 0.86); border-radius: 20px; opacity: 0.72; transition: opacity 140ms ease-out; }
[data-pd-full-pill]:is(:hover, :focus-within) { opacity: 1; }
[data-pd-full-pill] button { height: 28px; padding: 0 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; font: inherit; font-weight: 600; white-space: nowrap; color: inherit; background: transparent; border: 0; border-radius: 14px; cursor: pointer; }
[data-pd-full-pill] button + button { flex: none; font-weight: 500; background: rgb(225 235 245 / 0.2); }
[data-pd-full-pill] button:hover { background: rgb(225 235 245 / 0.28); }
[data-pd-full-pill] button:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }

/* Labels go before buttons do. */
@media (max-width: 860px) {
  :is([data-pd-bar-btn], [data-pd-bar-badge]) > [data-pd-bar-label] { display: none; }
  [data-pd-bar-btn] { padding: 0 8px; }
}
@media (max-width: 620px) {
  [data-pd-bar-row] { gap: 2px; padding: 5px 6px; }
  [data-pd-bar-row] [data-pd-seg] > button { padding: 0 9px; }
  [data-pd-bar-seg-word] { display: none; }
  [data-pd-bar]:not([data-vertical]) > [data-pd-bar-hang-up] { margin: 0 6px 0 0; }
  [data-pd-bar-hang-up] > svg { display: block; }
  [data-pd-bar-hang-up] > span { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  [data-pd-link-flow] { animation: none; }
  [data-pd-switch] > i, [data-pd-switch] > i::after, [data-pd-full-pill] { transition: none; }
}
`;

export function useSessionStyles(): void { styleOnce('pd-session', CSS); }
