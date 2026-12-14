import { useSessionStyles } from '@pd/viewer';
import { styleOnce } from '@pd/ui';
import { canHost } from '../lib/platform';
import { useHomeStyles } from '@pd/machines';

/* The phone app. Everything here hangs on the data-phone of the Android build
 * (src/main.tsx), so a narrow desktop window and the web stay as they are.
 *
 * Nothing to touch is smaller than 44 px. Colours come only from the theme
 * tokens: an uploaded theme restyles this. */
const CSS = `
:root[data-phone] { -webkit-tap-highlight-color: transparent; }
:root[data-phone] :is(button, summary, [data-pd-chips]) { user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
[data-pd-phone] { position: relative; height: 100%; overflow: hidden; font: 16px/1.45 system-ui, -apple-system, Roboto, sans-serif; color: var(--text-1); background: var(--bg-base); }
[data-pd-phone] :is(h1, h2, p, dl, dd) { margin: 0; }
[data-pd-phone-layer] { position: absolute; inset: 0; display: flex; flex-direction: column; }
[data-pd-phone-layer][hidden] { display: none; }

[data-pd-phone-page] { display: flex; flex-direction: column; flex: 1; min-height: 0; box-sizing: border-box; width: 100%; max-width: 640px; margin: 0 auto; font-size: 16px; }
[data-pd-phone-head] { display: flex; flex: none; align-items: center; gap: 4px; min-height: 56px; padding: 4px 8px 0 20px; }
[data-pd-phone-head] h1 { flex: 1; font-size: 24px; font-weight: 700; letter-spacing: -0.01em; }
[data-pd-phone-head] > [data-pd-tap]:first-child { margin-left: -12px; }
[data-pd-tap] { position: relative; display: inline-flex; flex: none; align-items: center; justify-content: center; width: 48px; height: 48px; padding: 0; color: var(--text-1); background: transparent; border: 0; border-radius: 24px; }
[data-pd-tap]:active { background: var(--bg-hover); }
[data-pd-tap][data-danger] { color: var(--red); }
[data-pd-phone-dot] { position: absolute; top: 8px; right: 8px; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); }

[data-pd-phone-page] > form { flex: none; padding: 8px 16px 0; }
[data-pd-phone] [data-pd-find] { height: 56px; padding: 0 6px 0 16px; border-radius: 16px; gap: 10px; }
[data-pd-phone] [data-pd-find] [data-pd-btn] { height: 44px; padding: 0 16px !important; }
[data-pd-chips], [data-pd-phone-keys] { display: flex; flex: none; gap: 8px; overflow-x: auto; scrollbar-width: none; }
[data-pd-chips]::-webkit-scrollbar, [data-pd-phone-keys]::-webkit-scrollbar { display: none; }
[data-pd-chips] { padding: 14px 16px 10px; }
:is([data-pd-chips], [data-pd-phone-keys]) > button { flex: none; height: 44px; padding: 0 16px; font: inherit; font-size: 15px; color: var(--text-1); white-space: nowrap; background: var(--bg-hover); border: 0; border-radius: 22px; }
:is([data-pd-chips], [data-pd-phone-keys]) > button[aria-pressed='true'] { font-weight: 600; color: var(--accent); background: color-mix(in srgb, var(--accent) 15%, transparent); }
[data-pd-phone-page] > main { display: flex; flex-direction: column; flex: 1; gap: 16px; min-height: 0; overflow-y: auto; padding: 4px 8px 24px; }

[data-pd-phone-row] { display: flex; align-items: center; gap: 16px; box-sizing: border-box; width: 100%; min-height: 72px; padding: 8px 12px; font: inherit; text-align: left; color: var(--text-1); background: transparent; border: 0; border-radius: 14px; }
[data-pd-phone-row]:active { background: var(--bg-hover); }
[data-pd-phone-row] > svg { color: var(--text-2); }
[data-pd-phone-row] > span:nth-child(2) { flex: 1; min-width: 0; }
[data-pd-phone-row] > span:nth-child(3) { flex: none; font-size: 14px; }
[data-pd-phone-row] :is(strong, small) { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-phone-row] strong { font-weight: 600; }
[data-pd-phone-row] small { font-size: 14px; color: var(--text-2); }
[data-pd-phone-open] { padding: 12px 0 4px; border-radius: 16px; background: color-mix(in srgb, var(--accent) 10%, transparent); }
[data-pd-phone-open] h2 { padding: 0 12px; font-size: 14px; font-weight: 600; color: var(--text-2); }
[data-pd-phone-open] > div { display: flex; align-items: center; padding-right: 4px; }
[data-pd-phone-card] { display: flex; flex-direction: column; gap: 12px; margin: 0 8px; padding: 18px; border-radius: 16px; background: var(--bg-surface); box-shadow: 0 0 0 1px var(--border-dim); }
[data-pd-phone-card] p { color: var(--text-2); }
[data-pd-phone-hint] { padding: 24px 18px; text-align: center; color: var(--text-2); }

/* Buttons and fields */
[data-phone] [data-pd-btn] { min-height: 44px; font-size: 16px !important; border-radius: 12px; }
[data-phone] [data-pd-btn]:hover:not(:disabled) { transform: none; box-shadow: none; }
[data-phone] [data-pd-input], [data-phone] [data-pd-sheet-field] input { height: 52px; font-size: 16px; border-radius: 12px; }
[data-phone] [data-pd-input] { padding: 0 14px; }

/* Dialogs come up from the bottom, above the keyboard */
[data-phone] [data-testid='modal-overlay'] { align-items: flex-end !important; padding: 24px 0 0 !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important; font: 16px/1.45 system-ui, -apple-system, Roboto, sans-serif; }
[data-phone] [data-testid='modal-overlay'] > [role='dialog'] { width: 100% !important; max-width: 560px !important; max-height: 100%; box-sizing: border-box; padding: 24px 20px 20px !important; margin: 0 auto; overflow-y: auto; border-width: 0 !important; border-radius: 24px 24px 0 0 !important; animation-name: pd-phone-up !important; }
[data-phone] [data-testid='modal-overlay'] > [role='dialog'] { color: var(--text-1); }
[data-phone] [data-testid='modal-overlay'] :is(h1, h2) { margin: 0 !important; font-size: 22px !important; }
[data-phone] [data-testid='modal-overlay'] p { font-size: 16px !important; }
@keyframes pd-phone-up { from { transform: translateY(40px); opacity: 0; } to { transform: none; opacity: 1; } }

[data-pd-phone-machine], [data-pd-login] { display: flex; flex-direction: column; gap: 18px; }
:is([data-pd-phone-machine], [data-pd-login]) :is(h2, p, dl, dd) { margin: 0; }
:is([data-pd-phone-machine], [data-pd-login]) p { color: var(--text-2); }
[data-pd-phone-machine] h2 { overflow-wrap: anywhere; }
[data-pd-phone-machine] > [data-pd-btn] { height: 52px; font-size: 17px !important; border-radius: 14px; }
[data-pd-phone-machine] label { font-weight: 500; }
[data-pd-phone-remember] { display: flex; align-items: center; gap: 12px; min-height: 48px; padding: 6px 8px 0 0; }
[data-pd-phone-remember] > span { flex: 1; }
[data-pd-phone-remember] small { display: block; font-size: 14px; color: var(--text-2); }
[data-pd-phone-machine] dl > div { display: flex; padding: 12px 0; border-bottom: 1px solid var(--border-dim); }
[data-pd-phone-machine] dt { flex: none; width: 110px; color: var(--text-2); }
[data-pd-phone-machine] dd { min-width: 0; overflow-wrap: anywhere; }
[data-pd-phone-edit] { margin-top: 18px; }
[data-pd-phone-edit] [data-pd-btn] { min-height: 44px; font-size: 15px !important; }
[data-pd-phone-edit] [data-pd-input] { min-height: 48px; font-size: 16px; }
[data-pd-phone-machine] [data-pd-options] { margin-top: -18px; }
[data-pd-phone-machine] [data-pd-options] > div { min-height: 48px; padding: 12px 8px 12px 0; font-size: 14px; }
[data-pd-phone-machine] [data-pd-options] > div:last-child { border-bottom: 0; }
[data-pd-phone-machine] [data-pd-options] strong { font-size: 16px; }
[data-phone] [data-testid='modal-overlay'] label > span { font-size: 14px !important; }
[data-pd-login-actions] { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
[data-pd-login-server] { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; margin: 12px 0 0; color: var(--text-2); overflow-wrap: anywhere; }
[data-pd-login-server] [data-pd-btn] { color: var(--accent) !important; }

/* Connecting: the same sheet, over the list */
[data-phone] [data-pd-sheet-page] { justify-content: flex-end; min-height: 0; padding: 24px 0 0; background: var(--pd-sys-overlay); }
[data-phone] [data-pd-sheet] { box-sizing: border-box; width: 100%; max-width: 560px; min-height: 0; padding: 24px 20px 20px; overflow-y: auto; font-size: 16px; border-width: 0; border-radius: 24px 24px 0 0; }
[data-phone] [data-pd-sheet] h1 { font-size: 22px; }
[data-phone] [data-pd-sheet] small { font-size: 14px; }
[data-phone] [data-pd-sheet-check] input { width: 24px; height: 24px; margin: 0 4px 0 0; }
[data-phone] [data-pd-sheet-actions] { display: flex; flex-wrap: wrap-reverse; }
[data-phone] [data-pd-sheet-actions] > * { flex: 1 1 40%; }
[data-phone] [data-pd-notice-cover] { padding: 12px; }
[data-phone] [data-pd-notice-cover] > [data-pd-sheet] { border-radius: 20px; }

/* A session, upright: name, picture, buttons, extra keys */
[data-pd-phone-session] { position: relative; display: grid; flex: 1; min-height: 0; grid-template: 'top' auto 'stage' minmax(0, 1fr) 'bar' auto 'keys' auto / minmax(0, 1fr); background: #000; }
[data-pd-phone-session] > [data-testid='viewer-stage'] { grid-area: stage; }
[data-pd-phone-top] { display: flex; grid-area: top; align-items: center; gap: 4px; padding: 4px 12px 6px 4px; background: var(--bg-surface); }
[data-pd-phone-top] > div { flex: 1; min-width: 0; }
[data-pd-phone-top] :is(h1, p) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-phone-top] h1 { font-size: 18px; font-weight: 600; line-height: 1.3; }
[data-pd-phone-top] p { font-size: 14px; color: var(--text-2); }
[data-pd-phone-bar] { display: flex; grid-area: bar; justify-content: space-around; padding: 6px 4px; background: var(--bg-surface); }
[data-pd-phone-bar] > button { position: relative; display: flex; flex: 1 1 auto; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-width: 48px; max-width: 84px; height: 54px; padding: 0 2px; font: inherit; font-size: 12px; line-height: 1.2; color: var(--text-1); background: transparent; border: 0; border-radius: 14px; }
[data-pd-phone-bar] > button > span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-pd-phone-bar] > button:active { background: var(--bg-hover); }
[data-pd-phone-bar] > button:is([aria-pressed='true'], [aria-expanded='true']) { color: var(--accent); background: color-mix(in srgb, var(--accent) 15%, transparent); }
[data-pd-phone-bar] > button:disabled { opacity: 0.45; }
[data-pd-phone-bar] > button[data-danger] { color: var(--red); }
[data-pd-phone-bar] [data-pd-phone-dot] { top: 6px; right: calc(50% - 18px); background: var(--yellow); }
[data-pd-phone-keys] { grid-area: keys; gap: 6px; padding: 6px 8px; background: var(--bg-surface); border-top: 1px solid var(--border-dim); touch-action: pan-x; }
[data-pd-phone-keys] > button { min-width: 44px; padding: 0 13px; font-size: 16px; border-radius: 10px; }
[data-pd-phone-keys] > button:active { background: var(--bg-active); }

[data-phone] [data-pd-phone-pop] { right: 8px; bottom: 74px; left: 8px; z-index: 26; width: auto; max-width: 420px; max-height: calc(100% - 90px); margin: 0 auto; font-size: 16px; }
[data-phone] [data-pd-phone-pop] [data-pd-seg] > button { height: 44px; font-size: 15px; }
[data-phone] [data-pd-pop-item] { position: relative; height: 48px; }
[data-pd-pop-item] > [data-pd-phone-dot] { position: static; margin-left: 10px; background: var(--yellow); }
[data-phone] [data-pd-phone-pop] :is(small, [data-pd-pop-note], [data-pd-pop-numbers] dt, [data-pd-pop-fields] label) { font-size: 14px; }
[data-phone] [data-pd-pop-fields] input { height: 44px; font-size: 16px; }
[data-phone] [data-pd-switch] { min-height: 48px; }
[data-phone] [data-testid='clipboard-panel'] { max-width: 480px !important; max-height: calc(100% - 16px); margin: 0 auto; padding: 16px !important; overflow-y: auto; font-size: 15px !important; border-radius: 16px !important; }
[data-phone] [data-testid='clipboard-panel'] button { min-width: 44px; min-height: 44px; font-size: 15px !important; border-radius: 10px !important; }
[data-phone] [data-testid='clipboard-panel'] textarea { font-size: 16px !important; }
[data-pd-phone-note] { position: absolute; right: 12px; bottom: 12px; left: 12px; z-index: 8; display: flex; align-items: center; gap: 14px; max-width: 480px; margin: 0 auto; padding: 12px 12px 12px 18px; box-sizing: border-box; font-size: 15px; background: var(--bg-surface); border-radius: 16px; box-shadow: 0 12px 40px rgb(0 0 0 / 0.5); }
[data-pd-phone-note] p { flex: 1; }
[data-phone] [data-pd-full-pill] { padding: 4px; border-radius: 26px; font-size: 15px; }
[data-phone] [data-pd-full-pill] button { height: 44px; border-radius: 22px; }

/* Sideways: the picture gets the height, the buttons a side. By width too, or
   an upright phone with its keyboard open would count as sideways. */
@media (min-width: 560px) and (orientation: landscape) {
  [data-pd-phone-session] { grid-template: 'stage bar' minmax(0, 1fr) 'keys bar' auto / minmax(0, 1fr) auto; }
  [data-pd-phone-session='left'] { grid-template: 'bar stage' minmax(0, 1fr) 'bar keys' auto / auto minmax(0, 1fr); }
  [data-pd-phone-top] { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); }
  [data-pd-phone-bar] { flex-direction: column; justify-content: safe center; gap: 4px; width: 80px; box-sizing: border-box; overflow-y: auto; scrollbar-width: none; }
  [data-pd-phone-bar] > button { flex: 0 1 54px; width: 72px; min-height: 48px; }
  [data-phone] [data-pd-phone-pop] { top: 8px; right: 88px; bottom: 8px; left: auto; width: 340px; max-height: none; margin: auto 0; height: fit-content; max-height: calc(100% - 16px); }
  [data-phone] [data-pd-phone-session='left'] [data-pd-phone-pop] { right: auto; left: 88px; }
}

/* Settings: one page */
[data-phone] [data-pd-settings] { font-size: 16px; }
[data-phone] [data-pd-set-group] > header > h2 { font-size: 16px; }
[data-phone] [data-pd-set-row] > :first-child { flex-basis: 150px; }
[data-phone] [data-pd-settings-page] { gap: 16px; padding: 12px 16px 32px; }
[data-phone] [data-pd-settings-page] small { font-size: 14px; }
[data-phone] [data-pd-set-group] > header { padding: 0 4px; }
[data-phone] [data-pd-set-card] { border-radius: 16px; }
[data-phone] [data-pd-set-row] { min-height: 60px; padding: 12px 16px; }
[data-phone] [data-pd-set-row]:has([role='switch']) { flex-wrap: nowrap; padding-right: 24px; }
[data-phone] [data-pd-set-row] [data-pd-seg] { flex: 1 1 100%; flex-wrap: nowrap !important; }
[data-phone] [data-pd-set-row] [data-pd-seg] > button { height: 44px; padding: 0 6px; font-size: 15px; }
[data-phone] [data-pd-settings-page] details > summary { display: flex; align-items: center; min-height: 48px; padding: 0 4px; font-weight: 600; color: var(--accent); list-style: none; }
[data-phone] [data-pd-settings-page] summary::after { content: ''; width: 8px; height: 8px; margin-left: 12px; border: solid currentColor; border-width: 0 2px 2px 0; transform: translateY(-2px) rotate(45deg); }
[data-phone] [data-pd-settings-page] details[open] > summary::after { transform: translateY(2px) rotate(225deg); }
[data-phone] [data-pd-settings-page] details > div { display: flex; flex-direction: column; gap: 16px; padding-top: 8px; }

/* Larger switches, about the size of the system's own */
[data-phone] button[role='switch']:not([data-pd-switch]) { flex: none; zoom: 1.4; }
[data-phone] [data-testid='toast-host'] { right: 12px !important; bottom: 84px !important; left: 12px !important; max-width: none !important; }

@media (prefers-reduced-motion: reduce) {
  @keyframes pd-phone-up { from { opacity: 0; } to { opacity: 1; } }
}
`;

export function usePhoneStyles(): void {
  if (canHost) return;
  // After the styles it changes.
  useHomeStyles();
  useSessionStyles();
  styleOnce('pd-phone', CSS);
}
