export interface AgentStatus {
  running: boolean;
  peer_id: string;
  approval_status: 'pending' | 'approved' | 'denied' | 'standalone';
  server_url: string | null;
  access_mode: 'full' | 'view_only' | 'no_incoming';
  password: string | null;
  /// Whether this host has a password at all: a generated one (then shown in
  /// `password`) or one the host chose (never shown). Null when unknown — the
  /// service's config is not readable by the app.
  password_set: boolean | null;
  /// Whether the host chose its own password. A `password` beside it is the
  /// temporary one, which works too. Null like `password_set`.
  own_password: boolean | null;
  /// The server lets both passwords work at once; an older one takes only one.
  both_passwords: boolean;
  /// Windows only: set when the PeerDesk service is installed and owns this
  /// machine's host identity ("running" | "stopped"); the app then shows the
  /// service's ID and does not host itself. Always null elsewhere.
  managed_by_service: null | 'running' | 'stopped';
}

/** One permission profile. Mirrors `PermissionToggles` in agent/src/config.rs,
 *  key for key: the agent stores the attended profile under these names. */
export interface PermissionToggles {
  allow_keyboard_mouse: boolean;
  allow_clipboard: boolean;
  allow_file_transfer: boolean;
  allow_terminal: boolean;
  /** The host's system audio, sent to the viewer. Off by default. */
  allow_audio: boolean;
}

/** Which profile a session runs under: 'attended' when the viewer used the
 *  generated password shown on the home screen, 'unattended' when they used a
 *  permanent one (see `select_profile` in agent/src/permissions.rs). */
export type PermissionProfile = 'attended' | 'unattended';

/** Mirrors `PermissionToggles::ATTENDED_DEFAULT` in agent/src/config.rs. */
export const ATTENDED_DEFAULT: PermissionToggles = {
  allow_keyboard_mouse: true,
  allow_clipboard: true,
  allow_file_transfer: false,
  allow_terminal: false,
  allow_audio: false,
};

export interface AppSettings {
  /// Schema stamp owned by the agent (`SETTINGS_VERSION` in agent/src/config.rs).
  /// The UI never sets it — `AppSettings::save` stamps every write — but it
  /// rides along on the object `get_settings` returns, so it is declared here
  /// rather than being silently dropped from the type.
  settings_version?: number;
  access_mode: 'full' | 'view_only' | 'no_incoming';
  show_approval_dialog: boolean;
  /// The same question for the own password. Absent until decided: then
  /// `show_approval_dialog` speaks for both (`asks` in PermissionTable.tsx).
  ask_with_own_password?: boolean | null;
  auto_disconnect_minutes: number | null;
  lock_screen_after_session: boolean;
  allow_keyboard_mouse: boolean;
  allow_clipboard: boolean;
  allow_file_transfer: boolean;
  allow_audio: boolean;
  allow_terminal: boolean;
  allow_remote_restart: boolean;
  block_user_input: boolean;
  /// The attended profile. The flat `allow_*` toggles above are the
  /// unattended one.
  attended_permissions: PermissionToggles;
  image_quality: string;
  codec: string;
  view_mode: string;
  show_remote_cursor: boolean;
  hardware_acceleration: boolean;
  start_on_boot: boolean;
  minimize_to_tray: boolean;
  auto_update: boolean;
  language: string;
  /// Where the viewer docks its in-session toolbar: 'top' | 'left' | 'bottom'
  /// | 'right'. Local to this device (no account sync). Read through
  /// `toToolbarPosition`, which turns anything else into 'top'.
  toolbar_position: string;
  /// The small bar on top of everything while someone is connected here.
  show_host_bar: boolean;
  /// For the sessions opened from here.
  open_sessions_full_screen: boolean;
  play_sound: boolean;
  /// On a Mac's keyboard.
  cmd_as_ctrl: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  access_mode: 'full',
  show_approval_dialog: true,
  auto_disconnect_minutes: null,
  lock_screen_after_session: false,
  allow_keyboard_mouse: true,
  allow_clipboard: true,
  // These two must mirror `AppSettings::default()` in agent/src/config.rs. They
  // are what the UI shows when `get_settings` fails, and the next toggle
  // persists the whole object -- so a stale `false` here silently revokes two
  // capabilities the host never turned off. `types.test.ts` pins them.
  allow_file_transfer: true,
  allow_audio: false,
  allow_terminal: true,
  allow_remote_restart: false,
  block_user_input: false,
  attended_permissions: ATTENDED_DEFAULT,
  image_quality: 'balanced',
  codec: 'auto',
  view_mode: 'fit',
  show_remote_cursor: true,
  hardware_acceleration: true,
  start_on_boot: false,
  minimize_to_tray: true,
  auto_update: true,
  language: '',
  // Mirrors `default_toolbar_position()` in agent/src/config.rs.
  toolbar_position: 'top',
  show_host_bar: true,
  open_sessions_full_screen: false,
  play_sound: true,
  cmd_as_ctrl: true,
};

export type SessionState = 'connecting' | 'negotiating' | 'connected' | 'error';

/** What was typed before the session was opened. */
export interface SessionStart { password: string; remember: boolean }

export interface Session {
  id: string;
  start?: SessionStart;
  state: SessionState;
  error?: string;
}
