// The machine list, shared by the web and desktop clients: what is in it, how
// it is searched, and the pieces that draw it. Like shared/viewer, components
// take a `t` translate function; each app owns its `home:*` catalog.
export { focusIsLost } from './focus';
export {
  NO_PLACE, PEER_ID_LENGTH, buildRows, connectTarget, countFor, filterRows, formatQuery, isPeerId, matchesQuery, missingDigits, placesOf, scopeOf, toRow,
  type ApiMachine, type ConnectTarget, type MachineRow, type Place, type Scope,
} from './list';
export { makeRecents, type RecentConnection, type Recents } from './recents';
export { Icon, type IconName } from './Icon';
export { HIDDEN_TEXT, useHomeStyles } from './homeStyles';
export { ConnectBar } from './ConnectBar';
export { MachineState } from './MachineState';
export { MachineTable } from './MachineTable';
export { MachineDetails, MachineFacts, MachineOptions, type MachineActions } from './MachineDetails';
export { MachineEdit, type MachineEditActions } from './MachineEdit';
export { buildPickerNodes, filterNodes, loadPlaceTree, placeKey, placementFor, type PickerNode, type Placement } from './placeNodes';
export { PlaceTree, type PlaceEntry } from './PlaceTree';
export { AgentVersion, isOlder, useLatestVersion } from './version';
export { ListEmpty, Notice } from './ListEmpty';
export { ServerDown } from './ServerDown';
