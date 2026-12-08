import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { styleOnce } from '@pd/ui';

type AccessMode = 'full' | 'view_only' | 'no_incoming';

interface ModeDropdownProps {
  value: AccessMode;
  onChange: (m: AccessMode) => void;
  /** id of the visible label naming this control. */
  labelledBy?: string;
}

/* Hover and focus in a stylesheet, not in mouse handlers. */
const CSS = `
[data-pd-mode-trigger] {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  padding: 7px 12px;
  font: inherit;
  font-size: 11px;
  text-align: left;
  color: var(--text-1);
  background: var(--bg-hover);
  border: 1px solid var(--border-dim);
  border-radius: 6px;
  cursor: pointer;
  user-select: none;
  transition: border-color 120ms ease-out;
}
[data-pd-mode-trigger]:hover { border-color: var(--text-3); }
[data-pd-mode-trigger]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
[data-pd-mode-option] {
  display: block;
  width: 100%;
  padding: 10px 14px;
  font: inherit;
  text-align: left;
  background: transparent;
  border: none;
  border-left: 2px solid transparent;
  cursor: pointer;
}
[data-pd-mode-option]:hover { background: var(--bg-hover); }
[data-pd-mode-option]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
[data-pd-mode-option][aria-selected='true'] {
  background: color-mix(in srgb, var(--accent) 12%, transparent);
  border-left-color: var(--accent);
}
@media (prefers-reduced-motion: reduce) {
  [data-pd-mode-trigger] { transition: none; }
}
`;

/**
 * The access-mode picker on the home screen. A button opens a listbox; the
 * arrow keys, Home and End move through it, Enter or Space picks, and Esc or
 * Tab closes it with focus back on the button.
 */
export function ModeDropdown({ value, onChange, labelledBy }: ModeDropdownProps) {
  styleOnce('pd-desktop-mode-dropdown', CSS);
  const { t } = useTranslation('viewer');
  const [open, setOpen] = useState(false);
  const listId = useId();
  const valueId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const MODES: { value: AccessMode; label: string; desc: string }[] = [
    { value: 'full', label: t('viewer:mode.full.label'), desc: t('viewer:mode.full.desc') },
    { value: 'view_only', label: t('viewer:mode.viewOnly.label'), desc: t('viewer:mode.viewOnly.desc') },
    { value: 'no_incoming', label: t('viewer:mode.noIncoming.label'), desc: t('viewer:mode.noIncoming.desc') },
  ];
  const selectedIndex = Math.max(0, MODES.findIndex((m) => m.value === value));
  const current = MODES[selectedIndex];

  // On open, land on the selected option.
  useEffect(() => {
    if (open) optionRefs.current[selectedIndex]?.focus();
    // Only on the open transition; later moves are the arrow keys' job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  const pick = (m: AccessMode) => {
    onChange(m);
    close(true);
  };

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
    }
  };

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = optionRefs.current.filter((el): el is HTMLButtonElement => el !== null);
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const move = (i: number) => items[(i + items.length) % items.length]?.focus();
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(at + 1); break;
      case 'ArrowUp': e.preventDefault(); move(at - 1); break;
      case 'Home': e.preventDefault(); move(0); break;
      case 'End': e.preventDefault(); move(items.length - 1); break;
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(true); break;
      case 'Tab': close(false); break;
    }
  };

  return (
    <div style={{ position: 'relative' }}>
      <button
        ref={triggerRef}
        type="button"
        data-pd-mode-trigger
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={labelledBy ? `${labelledBy} ${valueId}` : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onTriggerKeyDown}
      >
        <span id={valueId}>{current.label}</span>
        <span aria-hidden style={{ color: 'var(--text-3)', fontSize: 10 }}>{open ? '▴' : '▾'}</span>
      </button>
      {open && (
        <>
          {/* Click-away catcher; keyboard users close with Esc or Tab. */}
          <div
            data-testid="mode-dropdown-backdrop"
            onClick={() => close(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 9 }}
          />
          <div
            id={listId}
            role="listbox"
            aria-labelledby={labelledBy}
            onKeyDown={onListKeyDown}
            style={{
              position: 'absolute',
              top: '100%',
              left: 0,
              right: 0,
              marginTop: 4,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-dim)',
              borderRadius: 8,
              overflow: 'hidden',
              zIndex: 10,
              boxShadow: '0 8px 24px rgba(0,0,0,.5)',
            }}
          >
            {MODES.map((m, i) => {
              const selected = m.value === value;
              return (
                <button
                  key={m.value}
                  ref={(el) => { optionRefs.current[i] = el; }}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  data-pd-mode-option
                  data-value={m.value}
                  onClick={() => pick(m.value)}
                >
                  <span style={{ display: 'block', fontSize: 12, color: selected ? 'var(--accent)' : 'var(--text-1)' }}>
                    {m.label}
                  </span>
                  <span style={{ display: 'block', fontSize: 10, color: 'var(--text-3)', marginTop: 2 }}>
                    {m.desc}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
