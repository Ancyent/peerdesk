import { PRESETS, toVideoFormat, type QualitySettings, type VideoFormat } from '@pd/viewer';
import { canHost } from '../lib/platform';
import type { AppSettings } from '../types';

export type ViewMode = 'fit' | 'original' | 'stretch';

/** On a phone fingers work the remote screen, so nothing could move a picture
 *  that is larger than the window. */
export const VIEW_MODES: ViewMode[] = canHost ? ['fit', 'original', 'stretch'] : ['fit', 'stretch'];
export const toViewMode = (v: string) => VIEW_MODES.find(m => m === v) ?? 'fit';

/** How this device wants to see other machines. */
export interface SessionPrefs {
  quality: QualitySettings;
  videoFormat: VideoFormat;
  viewMode: ViewMode;
  fullScreen: boolean;
  sound: boolean;
  /** Off only on a phone, where it is a choice: elsewhere the other machine
   *  decides. */
  clipboard: boolean;
  /** Command on a Mac's keyboard is Ctrl on the other machine. */
  cmdAsCtrl: boolean;
}

/** The names the settings file has always used for the pictures. */
const PICTURES: Record<string, QualitySettings | undefined> = {
  best: PRESETS.good, balanced: PRESETS.balanced, performance: PRESETS.reaction,
};

export const DEFAULT_PREFS: SessionPrefs = { quality: PRESETS.balanced, videoFormat: 'auto', viewMode: 'fit', fullScreen: false, sound: true, clipboard: true, cmdAsCtrl: true };

/** The file can be edited by hand: anything unknown reads as the default. */
export function sessionPrefs(s: AppSettings): SessionPrefs {
  return {
    quality: PICTURES[s.image_quality] ?? PRESETS.balanced,
    videoFormat: toVideoFormat(s.codec),
    viewMode: toViewMode(s.view_mode),
    fullScreen: s.open_sessions_full_screen,
    sound: s.play_sound,
    clipboard: canHost || s.allow_clipboard,
    cmdAsCtrl: s.cmd_as_ctrl,
  };
}
