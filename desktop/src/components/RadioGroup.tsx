import { useId, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { styleOnce } from '@pd/ui';
import { SectionTitle } from './SectionTitle';

export interface RadioOption<T extends string> {
  value: T;
  label: string;
  /** Optional second line under the label. */
  desc?: string;
}

interface Props<T extends string> {
  /** Visible group name, rendered as a SectionTitle and used as the group's
   *  accessible name. */
  label: string;
  value: T;
  options: RadioOption<T>[];
  onChange: (value: T) => void;
}

/* Hover and focus live in a stylesheet, not in mouse handlers. Attribute hooks
 * rather than classes, matching shared/ui. */
const CSS = `
[data-pd-radio] {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  margin: 0 0 4px;
  padding: 5px 6px;
  font: inherit;
  text-align: left;
  color: var(--text-1);
  background: transparent;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 120ms ease-out;
}
[data-pd-radio]:hover { background: var(--bg-hover); }
[data-pd-radio]:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
[data-pd-radio] > [data-pd-radio-dot] {
  width: 14px;
  height: 14px;
  margin-top: 1px;
  border-radius: 50%;
  border: 2px solid var(--text-3);
  background: transparent;
  flex-shrink: 0;
  box-sizing: border-box;
}
[data-pd-radio][aria-checked='true'] > [data-pd-radio-dot] {
  border-color: var(--accent);
  background: var(--accent);
  box-shadow: inset 0 0 0 2px var(--bg-surface);
}
@media (prefers-reduced-motion: reduce) {
  [data-pd-radio] { transition: none; }
}
`;

/**
 * A single-choice list, keyboard operable as a WAI-ARIA radio group: Tab
 * enters on the checked option, the arrow keys (and Home/End) move and select.
 */
export function RadioGroup<T extends string>({ label, value, options, onChange }: Props<T>) {
  styleOnce('pd-desktop-radio', CSS);
  const labelId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  // The checked option holds the tab stop; with none checked, the first does.
  const checkedIndex = options.findIndex((o) => o.value === value);
  const tabStop = checkedIndex >= 0 ? checkedIndex : 0;

  const select = (index: number) => {
    const n = options.length;
    const i = ((index % n) + n) % n;
    refs.current[i]?.focus();
    onChange(options[i].value);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowRight':
        e.preventDefault(); select(index + 1); break;
      case 'ArrowUp':
      case 'ArrowLeft':
        e.preventDefault(); select(index - 1); break;
      case 'Home':
        e.preventDefault(); select(0); break;
      case 'End':
        e.preventDefault(); select(options.length - 1); break;
    }
  };

  return (
    <div style={{ marginBottom: 16 }}>
      <SectionTitle id={labelId}>{label}</SectionTitle>
      <div role="radiogroup" aria-labelledby={labelId}>
        {options.map((o, i) => {
          const checked = o.value === value;
          return (
            <button
              key={o.value}
              ref={(el) => { refs.current[i] = el; }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={i === tabStop ? 0 : -1}
              data-pd-radio
              data-value={o.value}
              onClick={() => onChange(o.value)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              <span data-pd-radio-dot aria-hidden />
              <span>
                <span style={{ display: 'block', fontSize: 12 }}>{o.label}</span>
                {o.desc && (
                  <span style={{ display: 'block', fontSize: 10, color: 'var(--text-2)', marginTop: 2 }}>{o.desc}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
