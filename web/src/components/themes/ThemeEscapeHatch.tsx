import { useTranslation } from 'react-i18next';
import { isThemeOff, setThemeOff } from '../../theme/themeRuntime';

/** The way out of a broken theme: `?theme=off`, and revert to default.
 *
 *  Listed in CRITICAL_COMPONENT_FILES (shared/ui/themeSurface.ts): no
 *  data-pd-* hook and only --pd-sys-* tokens, which no theme may set. A theme
 *  that hides every published button (display: none is allowed on them) must
 *  still leave these two controls visible and usable, or the page that undoes
 *  a theme could be broken by the theme it undoes. Hence raw <button>s rather
 *  than the shared Button, which carries a hook. */

const PANEL = {
  border: '1px solid var(--pd-sys-border-dim, rgba(148,176,200,0.14))',
  borderRadius: 'var(--pd-sys-radius, 12px)',
  background: 'var(--pd-sys-surface-bg, rgba(255,255,255,0.07))',
  padding: 16,
  color: 'var(--pd-sys-text-2, #b9c7d8)',
  fontSize: 13,
  lineHeight: 1.5,
} as const;

const BUTTON = {
  padding: '7px 14px',
  borderRadius: 8,
  border: '1px solid var(--pd-sys-border, rgba(34,197,176,0.24))',
  background: 'transparent',
  color: 'var(--pd-sys-text-1, #f2f6fa)',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
} as const;

const CODE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 12,
  padding: '1px 5px',
  borderRadius: 4,
  background: 'var(--pd-sys-accent-bg, rgba(34,197,176,0.14))',
  color: 'var(--pd-sys-text-1, #f2f6fa)',
} as const;

interface PanelProps {
  /** False while the built-in theme is already active. */
  canRevert: boolean;
  reverting: boolean;
  onRevert: () => void;
}

export function ThemeEscapePanel({ canRevert, reverting, onRevert }: PanelProps) {
  const { t } = useTranslation('themes');
  const off = isThemeOff();
  const example = `${window.location.origin}${window.location.pathname}?theme=off`;

  return (
    <section aria-labelledby="pd-theme-escape-heading" style={PANEL}>
      <h3 id="pd-theme-escape-heading" style={{ margin: '0 0 6px', fontSize: 14, color: 'var(--pd-sys-text-1, #f2f6fa)' }}>
        {t('themes:escape.heading')}
      </h3>
      <p style={{ margin: '0 0 6px' }}>{t('themes:escape.body')}</p>
      <p style={{ margin: '0 0 12px', overflowWrap: 'anywhere' }}>
        {t('themes:escape.example')} <code style={CODE}>{example}</code>
      </p>
      {off && (
        <p role="status" style={{ margin: '0 0 12px', color: 'var(--pd-sys-text-1, #f2f6fa)' }}>
          {t('themes:escape.offNotice')}
        </p>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button type="button" style={BUTTON} onClick={() => setThemeOff(!off)}>
          {off ? t('themes:escape.turnOn') : t('themes:escape.turnOff')}
        </button>
        <button
          type="button"
          style={{ ...BUTTON, opacity: canRevert && !reverting ? 1 : 0.5, cursor: canRevert && !reverting ? 'pointer' : 'default' }}
          disabled={!canRevert || reverting}
          aria-busy={reverting || undefined}
          title={t('themes:escape.revertHint')}
          onClick={onRevert}
        >
          {t('themes:escape.revert')}
        </button>
      </div>
    </section>
  );
}

/** A slim bar on every dashboard page while the theme is off in this tab, so
 *  nobody forgets they are looking at the default look. */
export function ThemeOffBanner() {
  const { t } = useTranslation('themes');
  if (!isThemeOff()) return null;
  return (
    <div
      role="status"
      style={{
        display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'center',
        padding: '6px 12px', fontSize: 12,
        background: 'var(--pd-sys-accent-bg, rgba(34,197,176,0.14))',
        color: 'var(--pd-sys-text-1, #f2f6fa)',
        borderBottom: '1px solid var(--pd-sys-border-dim, rgba(148,176,200,0.14))',
      }}
    >
      <span>{t('themes:escape.offNotice')}</span>
      <button type="button" style={{ ...BUTTON, padding: '3px 10px', fontSize: 12 }} onClick={() => setThemeOff(false)}>
        {t('themes:escape.turnOn')}
      </button>
    </div>
  );
}
