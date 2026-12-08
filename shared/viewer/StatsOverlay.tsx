// Live connection stats, drawn over the remote screen. Shared by the web and
// desktop viewers. Strings come in through `t`, like the clipboard panel, so
// this file needs no i18n library of its own.
import type { LiveStats } from './stats';
import { cornerStyle, type Corner } from './corner';
import type { T } from './t';

export interface StatsOverlayProps {
  stats: LiveStats | null;
  targetKbps: number;
  t: T;
  /** Which corner of the stage it sits in, so it stays clear of the toolbar
   *  and the monitor picker. */
  corner?: Corner;
}

export function StatsOverlay({ stats, targetKbps, t, corner = 'top-left' }: StatsOverlayProps) {
  const row = (label: string, value: string) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16 }}>
      <span style={{ color: 'var(--text-3)' }}>{label}</span><span>{value}</span>
    </div>
  );
  const v = (n: number | null | undefined, suffix = '') => (n == null ? '—' : `${n}${suffix}`);
  return (
    <div data-testid="stats-overlay" style={{ position: 'absolute', ...cornerStyle(corner),
      background: 'color-mix(in srgb, var(--bg-base) 85%, transparent)', color: 'var(--text-1)',
      border: '1px solid var(--border-dim)',
      font: '11px/1.5 monospace', padding: '8px 10px', borderRadius: 6, pointerEvents: 'none', zIndex: 10 }}>
      {/* "FPS" and "Codec" stay untranslated on purpose: both are universal
          technical abbreviations, written the same way in every language we
          ship (Romanian included), like the "kbps" and "ms" units. */}
      {row('FPS', v(stats?.fps))}
      {row(t('viewer:stats.speed'), v(stats?.bitrateKbps, ' kbps'))}
      {row(t('viewer:stats.target'), `${targetKbps} kbps`)}
      {row(t('viewer:stats.delay'), v(stats?.rttMs, ' ms'))}
      {row(t('viewer:stats.res'), stats?.width ? `${stats.width}×${stats.height}` : '—')}
      {row('Codec', stats?.codec ?? '—')}
      {row(t('viewer:stats.loss'), stats?.lossPct == null ? '—' : `${stats.lossPct.toFixed(1)}%`)}
    </div>
  );
}
