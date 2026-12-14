import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS } from './types';

// DEFAULT_SETTINGS is a hand-written mirror of `AppSettings::default()` in
// agent/src/config.rs. Nothing checks the two against each other at build time,
// so a default flipped on the Rust side drifts here silently -- which is
// exactly what happened when file transfer and the terminal moved to `true`.
//
// The drift is not cosmetic. useSettings falls back to DEFAULT_SETTINGS when
// `get_settings` fails, and `updateSetting` then persists the WHOLE object on
// the next toggle. A stale `false` therefore writes a denial the host never
// chose, for a capability they were using a minute ago.
describe('DEFAULT_SETTINGS mirrors the agent defaults', () => {
  it('permits the capabilities that worked before enforcement', () => {
    expect(
      DEFAULT_SETTINGS.allow_file_transfer,
      'file transfer ran unconditionally before this feature -- a `false` fallback revokes it',
    ).toBe(true);
    expect(
      DEFAULT_SETTINGS.allow_terminal,
      'the terminal IS the session on a headless host -- a `false` fallback ends it',
    ).toBe(true);
    expect(DEFAULT_SETTINGS.allow_keyboard_mouse).toBe(true);
    expect(DEFAULT_SETTINGS.allow_clipboard).toBe(true);
    expect(DEFAULT_SETTINGS.access_mode).toBe('full');
  });

  it('docks the viewer toolbar to the top, like `default_toolbar_position()`', () => {
    // The toolbar was a strip across the top before it was configurable; a
    // fallback to anything else would move it for every user whose settings
    // failed to load.
    expect(DEFAULT_SETTINGS.toolbar_position).toBe('top');
  });

  it('uses Command as Ctrl until told not to', () => {
    expect(DEFAULT_SETTINGS.cmd_as_ctrl).toBe(true);
  });

  it('shows who is connected until told not to', () => {
    expect(DEFAULT_SETTINGS.show_host_bar).toBe(true);
  });

  it('keeps the settings the agent also defaults off', () => {
    // Audio is off until the host turns it on (the agent forces it off on
    // upgrade too), and these two have no implementation at all; `true` here
    // would stream sound or claim capabilities the host never chose.
    expect(DEFAULT_SETTINGS.allow_audio).toBe(false);
    expect(DEFAULT_SETTINGS.allow_remote_restart).toBe(false);
    expect(DEFAULT_SETTINGS.block_user_input).toBe(false);
  });

  it('restricts only the attended profile, like `PermissionToggles::ATTENDED_DEFAULT`', () => {
    // A fallback that opened file transfer or the shell to support sessions
    // would be persisted by the next toggle as if the host had chosen it.
    expect(DEFAULT_SETTINGS.attended_permissions).toEqual({
      allow_keyboard_mouse: true,
      allow_clipboard: true,
      allow_file_transfer: false,
      allow_terminal: false,
      allow_audio: false,
    });
  });
});
