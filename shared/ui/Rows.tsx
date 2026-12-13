import { useId, type CSSProperties, type ReactNode } from 'react';
import { useSegmentedStyles } from './segmented';
import { styleOnce } from './styleOnce';
import { Toggle } from './Toggle';

/* Groups of rows: a name on the left and its control on the right. Settings
 * and lists in both apps. Colours come only from the theme tokens. */
const CSS = `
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
[data-pd-set-note] { padding: 10px 14px; color: var(--text-2); border-radius: 10px; background: color-mix(in srgb, var(--accent) 10%, transparent); }
`;

function useRowStyles() {
  styleOnce('pd-rows', CSS);
  useSegmentedStyles();
}

export function Group({ title, note, children }: { title?: string; note?: ReactNode; children: ReactNode }) {
  useRowStyles();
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
