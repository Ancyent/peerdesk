// Quality presets the viewer can ask the host to stream at.
export interface QualitySettings {
  bitrate_kbps: number;
  fps: number;
  max_height: number; // 0 = native
}

export type PresetId = 'good' | 'balanced' | 'reaction' | 'custom';

export const PRESETS: Record<Exclude<PresetId, 'custom'>, QualitySettings> = {
  good:     { bitrate_kbps: 4000, fps: 30, max_height: 0 },
  balanced: { bitrate_kbps: 2000, fps: 30, max_height: 1080 },
  reaction: { bitrate_kbps: 800,  fps: 30, max_height: 720 },
};

export const DEFAULT_PRESET: PresetId = 'balanced';

/** Ready-made pictures under Custom, above the everyday ones: for a film, for
 *  motion, for a large screen. None goes past 8 Mbit/s and 60 frames a second,
 *  where every agent clamps, so each looks the same on any host. */
export type ExtraPresetId = 'movie' | 'smooth' | 'detail';
export const EXTRA_PRESETS: Record<ExtraPresetId, QualitySettings> = {
  movie:  { bitrate_kbps: 8000, fps: 30, max_height: 1080 },
  smooth: { bitrate_kbps: 6000, fps: 60, max_height: 720 },
  detail: { bitrate_kbps: 8000, fps: 30, max_height: 0 },
};

/** What someone picks their own picture from: no number to type. */
export const FPS_CHOICES = [15, 24, 30, 60] as const;
export const MBPS_CHOICES = [1, 2, 4, 6, 8] as const;

/** The choice closest to `value`: an earlier own picture, or a preset's, opens
 *  on something that can be shown as picked. */
export function nearest(choices: readonly number[], value: number): number {
  return choices.reduce((best, c) => (Math.abs(c - value) < Math.abs(best - value) ? c : best), choices[0]);
}

export function clampCustom(fps: number, bitrate_kbps: number): QualitySettings {
  return {
    fps: Math.min(60, Math.max(1, Math.round(fps) || 30)),
    bitrate_kbps: Math.min(8000, Math.max(100, Math.round(bitrate_kbps) || 2000)),
    max_height: 0,
  };
}
