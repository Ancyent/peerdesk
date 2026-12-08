import { useState } from 'react';
import { useTranslation } from 'react-i18next';

type AccessMode = 'full' | 'view_only' | 'no_incoming';

interface ModeDropdownProps {
  value: AccessMode;
  onChange: (m: AccessMode) => void;
}

export function ModeDropdown({ value, onChange }: ModeDropdownProps) {
  const { t } = useTranslation('viewer');
  const [open, setOpen] = useState(false);
  const MODES: { value: AccessMode; label: string; desc: string }[] = [
    { value: 'full', label: t('viewer:mode.full.label'), desc: t('viewer:mode.full.desc') },
    { value: 'view_only', label: t('viewer:mode.viewOnly.label'), desc: t('viewer:mode.viewOnly.desc') },
    { value: 'no_incoming', label: t('viewer:mode.noIncoming.label'), desc: t('viewer:mode.noIncoming.desc') },
  ];
  const current = MODES.find((m) => m.value === value) ?? MODES[0];

  return (
    <div style={{ position: 'relative' }}>
      <div
        onClick={() => setOpen((o) => !o)}
        style={{
          background: 'var(--bg-hover)',
          border: '1px solid var(--border-dim)',
          borderRadius: 6,
          padding: '7px 12px',
          fontSize: 11,
          color: 'var(--text-1)',
          cursor: 'pointer',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          userSelect: 'none',
        }}
      >
        {current.label}
        <span style={{ color: 'var(--text-3)', fontSize: 10 }}>{open ? '▴' : '▾'}</span>
      </div>
      {open && (
        <>
          <div
            onClick={() => setOpen(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 9 }}
          />
          <div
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
            {MODES.map((m) => (
              <div
                key={m.value}
                onClick={() => {
                  onChange(m.value);
                  setOpen(false);
                }}
                style={{
                  padding: '10px 14px',
                  cursor: 'pointer',
                  background: m.value === value ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                  borderLeft:
                    m.value === value ? '2px solid var(--accent)' : '2px solid transparent',
                }}
                onMouseEnter={(e) => {
                  if (m.value !== value)
                    e.currentTarget.style.background = 'var(--bg-hover)';
                }}
                onMouseLeave={(e) => {
                  if (m.value !== value)
                    e.currentTarget.style.background = 'transparent';
                }}
              >
                <div
                  style={{
                    fontSize: 12,
                    color: m.value === value ? 'var(--accent)' : 'var(--text-1)',
                  }}
                >
                  {m.label}
                </div>
                <div style={{ fontSize: 10, color: 'var(--text-3)', marginTop: 2 }}>
                  {m.desc}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
