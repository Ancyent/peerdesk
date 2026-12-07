import type { CSSProperties } from 'react';
import type { ThemeSwatch as Swatch } from '../../api/client';

/** A miniature of the app drawn from the colours a theme actually applies:
 *  page background with an aurora, a card, a line of text, an accent button.
 *
 *  Unlike an author's screenshot it cannot show something the theme does not
 *  do, which is why the detail view labels the two differently. The values
 *  come from the server already reduced to plain colours (theme_css.swatch),
 *  so nothing here can carry a url(). */

const FALLBACK: Record<string, string> = {
  '--bg-base': '#0b111c',
  '--bg-surface': '#172131',
  '--accent': '#22c5b0',
  '--accent-2': '#3ba7f0',
  '--text-1': '#f2f6fa',
  '--border': 'rgba(148,176,200,0.2)',
};

interface Props {
  swatch: Swatch;
  scheme: 'dark' | 'light';
  style?: CSSProperties;
  label?: string;
}

export function ThemeSwatch({ swatch, scheme, style, label }: Props) {
  const v = (name: string) => swatch[scheme]?.[name] ?? swatch.dark?.[name] ?? FALLBACK[name];
  const accent = v('--accent');
  const accent2 = v('--accent-2');

  return (
    <div
      role="img"
      aria-label={label}
      style={{
        position: 'relative', overflow: 'hidden', width: '100%', aspectRatio: '16 / 10',
        background: v('--bg-base'), ...style,
      }}
    >
      <div aria-hidden style={{
        position: 'absolute', inset: 0,
        // color-mix rather than appending hex alpha: a value may be rgb()/hsl().
        background: `radial-gradient(60% 70% at 18% 15%, color-mix(in srgb, ${accent} 33%, transparent), transparent 70%),`
          + ` radial-gradient(55% 60% at 85% 10%, color-mix(in srgb, ${accent2} 30%, transparent), transparent 70%)`,
      }} />
      <div aria-hidden style={{
        position: 'absolute', left: '12%', right: '12%', top: '22%', bottom: '18%',
        background: v('--bg-surface'), border: `1px solid ${v('--border')}`, borderRadius: 8,
        padding: '8% 7%', display: 'flex', flexDirection: 'column', gap: '10%',
      }}>
        <div style={{ height: 7, width: '55%', borderRadius: 4, background: v('--text-1'), opacity: 0.9 }} />
        <div style={{ height: 5, width: '80%', borderRadius: 3, background: v('--text-1'), opacity: 0.35 }} />
        <div style={{ marginTop: 'auto', alignSelf: 'flex-start', height: 14, width: '38%', borderRadius: 5, background: accent }} />
      </div>
    </div>
  );
}
