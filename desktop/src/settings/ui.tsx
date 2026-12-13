import { useId, type CSSProperties, type ReactNode } from 'react';
import { styleOnce } from '@pd/ui';
import { useSessionStyles } from '@pd/viewer';
import { Toggle } from '../components/Toggle';

/* The settings pages: groups of rows, a name on the left and its control on
 * the right. Colours come only from the theme tokens. */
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

[data-pd-set-group] { display: flex; flex-direction: column; gap: 10px; }
[data-pd-set-group] > header > h2 { font-size: 15px; font-weight: 600; }
[data-pd-set-group] > header > p { color: var(--text-2); }
[data-pd-set-card] { border-radius: 12px; background: var(--bg-surface); box-shadow: 0 0 0 1px var(--border-dim); }
[data-pd-set-card] > * + * { border-top: 1px solid var(--border-dim); }
[data-pd-set-row] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; box-sizing: border-box; min-height: 44px; padding: 9px 16px; }
[data-pd-set-row] > :first-child { flex: 1 1 220px; min-width: 0; }
[data-pd-set-row] small { display: block; font-size: 13px; color: var(--text-2); }
[data-pd-set-value] { color: var(--text-2); overflow-wrap: anywhere; user-select: text; }
[data-pd-set-field] { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; padding: 11px 16px; }
[data-pd-set-field] > label { flex: 0 0 78px; }
[data-pd-set-field] > :nth-child(2) { flex: 1 1 240px; min-width: 0; }

[data-pd-set-table] { width: 100%; border-collapse: collapse; table-layout: fixed; }
[data-pd-set-table] :is(th, td) { padding: 10px 8px 10px 0; text-align: left; font-weight: 400; vertical-align: middle; border-top: 1px solid var(--border-dim); }
[data-pd-set-table] thead th { vertical-align: top; font-weight: 600; border-top: 0; }
[data-pd-set-table] thead small { display: block; font-size: 12px; font-weight: 400; color: var(--text-2); }
[data-pd-set-table] tbody small { display: block; font-size: 13px; color: var(--text-2); }
[data-pd-set-table] td > * { vertical-align: middle; }
[data-pd-set-table] tr > :first-child { width: 42%; padding-left: 16px; }
[data-pd-set-now] { display: inline-block; margin-top: 3px; padding: 0 7px; font-size: 11px; font-weight: 600; color: var(--accent-ink); background: var(--accent); border-radius: 999px; }
[data-pd-set-note] { padding: 10px 14px; color: var(--text-2); border-radius: 10px; background: color-mix(in srgb, var(--accent) 10%, transparent); }

@media (max-width: 700px) {
  [data-pd-settings-top] { grid-template-columns: 1fr; }
  [data-pd-settings-tabs] { overflow-x: auto; }
  [data-pd-settings-tabs] > button { flex: 1 0 auto; min-width: 64px; }
  [data-pd-settings-page] { padding: 16px 12px 32px; }
}
`;

export function useSettingsStyles() {
  styleOnce('pd-desktop-settings', CSS);
  // The segmented control.
  useSessionStyles();
}

export function Group({ title, note, children }: { title?: string; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section data-pd-set-group aria-labelledby={title && id}>
      {title && <header><h2 id={id}>{title}</h2>{note && <p>{note}</p>}</header>}
      <div data-pd-set-card>{children}</div>
    </section>
  );
}

export function Row({ label, note, strong, children, style }: {
  label: ReactNode; note?: ReactNode; strong?: boolean; children?: ReactNode; style?: CSSProperties;
}) {
  return (
    <div data-pd-set-row style={style}>
      <div>
        <span style={strong ? { fontWeight: 600 } : undefined}>{label}</span>
        {note && <small>{note}</small>}
      </div>
      {children}
    </div>
  );
}

export function SwitchRow({ label, note, value, onChange }: {
  label: string; note?: ReactNode; value: boolean; onChange: (v: boolean) => void;
}) {
  return <Row label={label} note={note}><Toggle label={label} value={value} onChange={onChange} /></Row>;
}

/** One of a few, all in sight. */
export function ChoiceRow<T extends string>({ label, note, value, options, onChange }: {
  label: string; note?: ReactNode; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (v: T) => void;
}) {
  return (
    <Row label={label} note={note}>
      <div data-pd-seg role="group" aria-label={label} style={{ flexWrap: 'wrap' }}>
        {options.map(o => (
          <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>
        ))}
      </div>
    </Row>
  );
}

export const ROW_BUTTON: CSSProperties = { padding: '6px 12px', fontSize: 13 };
