// Viewer pieces shared by the web and desktop clients. Components take a `t`
// translate function instead of importing an i18n library: shared/ has no
// node_modules of its own, and each app owns its `viewer:*` catalogs.
export type { T } from './t';
export { PRESETS, DEFAULT_PRESET, clampCustom, type QualitySettings, type PresetId } from './quality';
export { parseStats, type LiveStats } from './stats';
export { useStats } from './useStats';
export { normToPx, pxToNorm, type Box } from './viewerGeom';
export { viewerErrorKey, isWrongPasswordKey, failureOf, type Failure, type FailureKind } from './viewerErrors';
export { formatPeerId } from './peerId';
export { cornerStyle, type Corner } from './corner';
export { StatsOverlay, type StatsOverlayProps } from './StatsOverlay';
export { orderedDisplays, type DisplayInfo } from './displays';
export {
  TOOLBAR_POSITIONS, DEFAULT_TOOLBAR_POSITION, toToolbarPosition, isVerticalToolbar, sessionFlexDirection,
  type ToolbarPosition,
} from './toolbarPosition';
export { VIDEO_FORMATS, VIDEO_FORMAT_KEY, toVideoFormat, type VideoFormat } from './videoFormat';
export { usePeerLink, type PeerMessage } from './usePeerLink';
export {
  useViewerSession,
  type Capabilities, type SendFn, type SessionPhase, type ViewerMessage, type ViewerSession,
} from './useViewerSession';
export { toIceServers, type TurnCredentials } from './iceServers';
export { useWheel } from './useWheel';
export { useLastPicture } from './useLastPicture';
export { TouchGestures, type TouchPoint, type GestureOutput, type GestureOptions } from './touchGestures';
export { NO_ZOOM, zoomBy, type Zoom } from './zoom';
export { pressWith, type Modifier, type KeyEventOut } from './stickyKeys';
export { SENTINEL as SOFT_KEYBOARD_SENTINEL, typedKeys, rearm as rearmSoftKeyboard, type KeyPress } from './softKeyboard';
export { SessionBar, FullscreenPill, PictureSettings, KeysSettings, type SessionBarProps } from './SessionBar';
export { SessionNotice, type SessionNoticeProps } from './SessionNotice';
export { TerminalStage, TerminalView } from './TerminalStage';
export { ConnectSheet, type ConnectSheetProps } from './ConnectSheet';
export { SessionIcon, type SessionIconName } from './SessionIcon';
export { useSessionStyles } from './sessionStyles';
export { sendKeyCombo, type KeyCombo } from './keyCombos';
export { isMac } from './remoteKeys';
export { useRemoteKeys } from './useRemoteKeys';
export { useOwnPointer } from './useOwnPointer';
export { RemotePointer } from './RemotePointer';
export { saveScreenshot } from './saveScreenshot';
export { useSavedPassword } from './useSavedPassword';
export { useSessionFullscreen } from './useSessionFullscreen';
export { formatAgo } from './ago';
