// Viewer pieces shared by the web and desktop clients. Components take a `t`
// translate function instead of importing an i18n library: shared/ has no
// node_modules of its own, and each app owns its `viewer:*` catalogs.
export type { T } from './t';
export { PRESETS, DEFAULT_PRESET, clampCustom, type QualitySettings, type PresetId } from './quality';
export { parseStats, type LiveStats } from './stats';
export { normToPx, pxToNorm, type Box } from './viewerGeom';
export { pickerItemColors, type PickerItemColors } from './pickerColors';
export { viewerErrorKey, isWrongPasswordKey } from './viewerErrors';
export { formatPeerId } from './peerId';
export { cornerStyle, type Corner } from './corner';
export { StatsOverlay, type StatsOverlayProps } from './StatsOverlay';
export { DisplaySelector, type DisplayInfo, type DisplaySelectorProps } from './DisplaySelector';
export { QualitySelector, type QualitySelectorProps } from './QualitySelector';
export {
  VIEWER_ACTIONS, viewerActions,
  type ViewerAction, type ViewerActionId, type ViewerActionCaps,
} from './toolbarActions';
export { WheelSteps } from './wheelSteps';
export { TouchGestures, type TouchPoint, type GestureOutput, type GestureOptions } from './touchGestures';
export { SENTINEL as SOFT_KEYBOARD_SENTINEL, typedKeys, rearm as rearmSoftKeyboard, type KeyPress } from './softKeyboard';
