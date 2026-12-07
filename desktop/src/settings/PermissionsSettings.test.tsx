// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PermissionsSettings, profileInUseFor } from './PermissionsSettings';
import { DEFAULT_SETTINGS, type AppSettings } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(ui: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(ui); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

// Plain DOM text lookup, matching the repo's testing-library-free pattern.
function findByText(text: string): Element | null {
  const all = document.body.querySelectorAll('*');
  for (const el of Array.from(all)) {
    if (el.children.length === 0 && el.textContent === text) return el;
  }
  return null;
}

function findAllByText(text: string): Element[] {
  const all = document.body.querySelectorAll('*');
  return Array.from(all).filter(el => el.children.length === 0 && el.textContent === text);
}

const ATTENDED = 'settings:permissions.profiles.attended.name';
const UNATTENDED = 'settings:permissions.profiles.unattended.name';

/** The switch for one permission (by its i18n item key) in one profile. */
function toggle(item: string, profile: 'attended' | 'unattended'): HTMLElement {
  const name = `settings:permissions.items.${item}.label (${profile === 'attended' ? ATTENDED : UNATTENDED})`;
  const el = document.body.querySelector<HTMLElement>(`[role="switch"][aria-label="${name}"]`);
  if (!el) throw new Error(`no switch named ${name}`);
  return el;
}

function click(el: HTMLElement) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
}

describe('PermissionsSettings', () => {
  it('drops the two toggles nothing implements', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(findByText('settings:permissions.items.remoteRestart.label')).toBeNull();
    expect(findByText('settings:permissions.items.blockUserInput.label')).toBeNull();
  });

  it('keeps the five that are enforced, each with a switch per profile', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    for (const key of ['keyboardMouse', 'clipboard', 'fileTransfer', 'audio', 'terminal']) {
      expect(findByText(`settings:permissions.items.${key}.label`)).not.toBeNull();
      expect(toggle(key, 'attended')).toBeTruthy();
      expect(toggle(key, 'unattended')).toBeTruthy();
    }
  });

  it('explains when each profile applies', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(findByText('settings:permissions.intro')).not.toBeNull();
    expect(findByText('settings:permissions.profiles.attended.when')).not.toBeNull();
    expect(findByText('settings:permissions.profiles.unattended.when')).not.toBeNull();
    expect(findByText('settings:permissions.accessModeNote')).not.toBeNull();
    // Named once on its card and once over its column of switches.
    expect(findAllByText(ATTENDED)).toHaveLength(2);
    expect(findAllByText(UNATTENDED)).toHaveLength(2);
  });

  it('shows each profile its own values', () => {
    // The defaults disagree on file transfer and the terminal, so a column
    // reading the other profile's value shows the wrong state.
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(toggle('fileTransfer', 'attended').getAttribute('aria-checked')).toBe('false');
    expect(toggle('fileTransfer', 'unattended').getAttribute('aria-checked')).toBe('true');
    expect(toggle('terminal', 'attended').getAttribute('aria-checked')).toBe('false');
    expect(toggle('terminal', 'unattended').getAttribute('aria-checked')).toBe('true');
    expect(toggle('keyboardMouse', 'attended').getAttribute('aria-checked')).toBe('true');
  });

  it('writes an attended change into attended_permissions only', () => {
    const updateSetting = vi.fn();
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={updateSetting} />);
    click(toggle('fileTransfer', 'attended'));
    expect(updateSetting).toHaveBeenCalledTimes(1);
    expect(updateSetting).toHaveBeenCalledWith('attended_permissions', {
      ...DEFAULT_SETTINGS.attended_permissions,
      allow_file_transfer: true,
    });
  });

  it('writes an unattended change into the flat key only', () => {
    const updateSetting = vi.fn();
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={updateSetting} />);
    click(toggle('fileTransfer', 'unattended'));
    expect(updateSetting).toHaveBeenCalledTimes(1);
    expect(updateSetting).toHaveBeenCalledWith('allow_file_transfer', false);
  });

  it('keeps the rest of the attended profile when one switch changes', () => {
    const updateSetting = vi.fn();
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      attended_permissions: {
        allow_keyboard_mouse: false,
        allow_clipboard: false,
        allow_file_transfer: true,
        allow_terminal: true,
        allow_audio: true,
      },
    };
    render(<PermissionsSettings settings={settings} updateSetting={updateSetting} />);
    click(toggle('keyboardMouse', 'attended'));
    expect(updateSetting).toHaveBeenCalledWith('attended_permissions', {
      allow_keyboard_mouse: true,
      allow_clipboard: false,
      allow_file_transfer: true,
      allow_terminal: true,
      allow_audio: true,
    });
  });

  it('marks nothing as not yet enforced, and explains audio', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(findByText('settings:permissions.notYetActive')).toBeNull();
    expect(findByText('settings:permissions.items.audio.desc')).not.toBeNull();
    expect(findByText('settings:permissions.items.clipboard.desc')).not.toBeNull();
  });

  it('shows audio off in both profiles by default', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(toggle('audio', 'attended').getAttribute('aria-checked')).toBe('false');
    expect(toggle('audio', 'unattended').getAttribute('aria-checked')).toBe('false');
    expect(toggle('audio', 'attended').getAttribute('aria-disabled')).toBeNull();
  });

  it('lets the host turn clipboard sync off in either profile, now that the agent enforces it', () => {
    const updateSetting = vi.fn();
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={updateSetting} />);
    click(toggle('clipboard', 'unattended'));
    expect(updateSetting).toHaveBeenCalledWith('allow_clipboard', false);
    click(toggle('clipboard', 'attended'));
    expect(updateSetting).toHaveBeenCalledWith('attended_permissions', {
      ...DEFAULT_SETTINGS.attended_permissions,
      allow_clipboard: !DEFAULT_SETTINGS.attended_permissions.allow_clipboard,
    });
  });

  it('lets the host turn audio on in each profile separately', () => {
    const updateSetting = vi.fn();
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={updateSetting} />);
    click(toggle('audio', 'unattended'));
    expect(updateSetting).toHaveBeenLastCalledWith('allow_audio', true);
    click(toggle('audio', 'attended'));
    expect(updateSetting).toHaveBeenLastCalledWith('attended_permissions', {
      ...DEFAULT_SETTINGS.attended_permissions,
      allow_audio: true,
    });
    expect(updateSetting).toHaveBeenCalledTimes(2);
  });

  it('marks the profile the current password selects', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} profileInUse="attended" />);
    const badge = findByText('settings:permissions.inUse')!;
    expect(badge.closest('[data-profile]')!.getAttribute('data-profile')).toBe('attended');
  });

  it('marks nothing when the profile in use is unknown', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(findByText('settings:permissions.inUse')).toBeNull();
  });

  it('hides every toggle behind the service notice when the service manages the host', () => {
    render(<PermissionsSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} managedByService="running" />);
    expect(findByText('home:serviceManaged')).not.toBeNull();
    for (const key of ['keyboardMouse', 'clipboard', 'fileTransfer', 'audio', 'terminal']) {
      expect(findByText(`settings:permissions.items.${key}.label`)).toBeNull();
    }
    expect(document.body.querySelector('[role="switch"]')).toBeNull();
  });
});

describe('profileInUseFor', () => {
  it('is attended while the generated password is shown', () => {
    expect(profileInUseFor('abcd2345', true)).toBe('attended');
  });

  it('is unattended when a password is set but never shown', () => {
    expect(profileInUseFor(null, true)).toBe('unattended');
  });

  it('is unknown when the app cannot tell', () => {
    expect(profileInUseFor(null, null)).toBeNull();
    expect(profileInUseFor(null, false)).toBeNull();
  });
});
