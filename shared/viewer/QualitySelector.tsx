// The quality preset menu, shared by the web and desktop viewers. Strings come
// in through `t`, so this file needs no i18n library of its own.
import { useState, type CSSProperties } from 'react';
import { PRESETS, clampCustom, type PresetId, type QualitySettings } from './quality';
import type { T } from './t';

const IDS: PresetId[] = ['good', 'balanced', 'reaction', 'custom'];

export interface QualitySelectorProps {
  onChange: (q: QualitySettings) => void;
  t: T;
}

/** Quality preset menu (used inside the toolbar "Quality" dropdown). */
export function QualitySelector({ onChange, t }: QualitySelectorProps) {
  const [preset, setPreset] = useState<PresetId>('balanced');
  const [fps, setFps] = useState(30);
  const [kbps, setKbps] = useState(2000);

  const apply = (p: PresetId, f = fps, k = kbps) =>
    onChange(p === 'custom' ? clampCustom(f, k) : PRESETS[p]);

  const row = (active: boolean): CSSProperties => ({
    textAlign: 'left',
    padding: '7px 10px',
    borderRadius: 6,
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: active ? 600 : 400,
    background: active ? 'color-mix(in srgb, var(--accent) 15%, transparent)' : 'transparent',
    color: active ? 'var(--accent)' : 'var(--text-1)',
    border: `1px solid ${active ? 'var(--border)' : 'transparent'}`,
    width: '100%',
    whiteSpace: 'nowrap',
    font: 'inherit',
  });
  const inp: CSSProperties = {
    background: 'var(--bg-hover)',
    border: '1px solid var(--border-dim)',
    borderRadius: 6,
    padding: '5px 8px',
    fontSize: 12,
    color: 'var(--text-1)',
    width: 70,
    outline: 'none',
  };
  const lbl: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    fontSize: 11,
    color: 'var(--text-3)',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 188 }}>
      {IDS.map((id) => (
        <button
          key={id}
          style={row(preset === id)}
          aria-pressed={preset === id}
          onClick={() => {
            setPreset(id);
            apply(id);
          }}
        >
          {t('viewer:quality.presets.' + id)}
        </button>
      ))}
      {preset === 'custom' && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            marginTop: 6,
            paddingTop: 9,
            borderTop: '1px solid var(--border-dim)',
          }}
        >
          <label style={lbl}>
            {/* Universal abbreviation, the same in every shipped language. */}
            FPS
            <input
              type="number"
              min={1}
              max={60}
              value={fps}
              style={inp}
              onChange={(e) => {
                const f = +e.target.value;
                setFps(f);
                apply('custom', f, kbps);
              }}
            />
          </label>
          <label style={lbl}>
            {t('viewer:quality.bitrateLabel')}
            <input
              type="number"
              min={100}
              max={8000}
              step={100}
              value={kbps}
              style={inp}
              onChange={(e) => {
                const k = +e.target.value;
                setKbps(k);
                apply('custom', fps, k);
              }}
            />
          </label>
        </div>
      )}
    </div>
  );
}
