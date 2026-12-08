interface ToggleProps {
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  /** Accessible name. Usually the text of the row the toggle sits in. */
  label: string;
}

// The visible track stays 34x18, but the button around it is padded to a
// 50x34 hit area so it can be hit on a touch screen. The negative margin keeps
// the padding from shifting the row layout.
const HIT_PAD = 8;

export function Toggle({ value, onChange, disabled, label }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!value)}
      style={{
        padding: HIT_PAD,
        margin: -HIT_PAD,
        background: 'none',
        border: 'none',
        borderRadius: 13,
        cursor: disabled ? 'default' : 'pointer',
        flexShrink: 0,
        opacity: disabled ? 0.4 : 1,
        lineHeight: 0,
      }}
    >
      <span
        style={{
          display: 'block',
          position: 'relative',
          width: 34,
          height: 18,
          boxSizing: 'border-box',
          background: value ? '#26c6da' : '#21262d',
          borderRadius: 9,
          // The off-state border has to stand out from the dark panel at 3:1
          // or more (WCAG non-text contrast); #30363d was about 1.4:1.
          border: `1px solid ${value ? '#00acc1' : '#6e7681'}`,
        }}
      >
        <span
          style={{
            position: 'absolute',
            width: 12,
            height: 12,
            background: value ? '#fff' : '#b3bdca',
            borderRadius: '50%',
            top: 2,
            left: value ? 18 : 2,
            transition: 'left 0.15s',
          }}
        />
      </span>
    </button>
  );
}
