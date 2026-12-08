// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../i18n';
import { SettingsScreen } from './SettingsScreen';
import { DEFAULT_SETTINGS } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../context/AppContext', () => ({
  useSettingsContext: () => ({ settings: DEFAULT_SETTINGS, loaded: true, updateSetting: vi.fn() }),
  useAgentContext: () => ({ status: { password: null, password_set: null, managed_by_service: null }, refresh: vi.fn() }),
}));
// The pages have their own suites; stand-ins keep this one about navigation.
vi.mock('../settings/AccessSettings', () => ({ AccessSettings: () => <div>page:access</div> }));
vi.mock('../settings/NetworkSettings', () => ({ NetworkSettings: () => <div>page:network</div> }));
vi.mock('../settings/PermissionsSettings', () => ({
  PermissionsSettings: () => <div>page:permissions</div>,
  profileInUseFor: () => null,
}));
vi.mock('../settings/DisplaySettings', () => ({ DisplaySettings: () => <div>page:display</div> }));
vi.mock('../settings/GeneralSettings', () => ({ GeneralSettings: () => <div>page:general</div> }));
vi.mock('../settings/AccountSettings', () => ({ AccountSettings: () => <div>page:account</div> }));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(onBack = () => {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<SettingsScreen onBack={onBack} />); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

const text = () => document.body.textContent ?? '';
const navItems = () => Array.from(document.querySelectorAll<HTMLButtonElement>('nav button'));
const navItem = (label: string) => navItems().find((b) => b.textContent?.endsWith(label))!;

describe('SettingsScreen navigation', () => {
  it('lists the pages as buttons in a labelled nav, with the open one marked', () => {
    render();
    expect(document.querySelector('nav')!.getAttribute('aria-label')).toBe('Settings sections');
    expect(navItems()).toHaveLength(6);
    expect(navItem('Access').getAttribute('aria-current')).toBe('page');
    expect(navItems().filter((b) => b.hasAttribute('aria-current'))).toHaveLength(1);
    expect(text()).toContain('page:access');
  });

  it('switches page on activation', () => {
    render();
    act(() => { navItem('Network').click(); });
    expect(text()).toContain('page:network');
    expect(navItem('Network').getAttribute('aria-current')).toBe('page');
    expect(navItem('Access').hasAttribute('aria-current')).toBe(false);
  });

  it('goes back', () => {
    const onBack = vi.fn();
    render(onBack);
    const back = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('Back'))!;
    act(() => { back.click(); });
    expect(onBack).toHaveBeenCalled();
  });
});
