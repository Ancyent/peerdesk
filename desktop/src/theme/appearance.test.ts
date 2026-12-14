// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { chooseAppearance, currentAppearance, startAppearance } from './appearance';

const attr = () => document.documentElement.getAttribute('data-theme');

function mockOs(dark: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: dark,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('desktop appearance', () => {
  it('stays dark on a light OS when the user never chose', () => {
    mockOs(false);
    startAppearance();
    expect(currentAppearance()).toBe('dark');
    expect(attr()).toBe('dark');
    // The default is not written down, so changing it later reaches these users.
    expect(localStorage.getItem('pd-theme')).toBeNull();
  });

  it('follows a choice made in another window', () => {
    mockOs(false);
    const stop = startAppearance();
    localStorage.setItem('pd-theme', 'light');
    window.dispatchEvent(new StorageEvent('storage', { key: 'pd-theme' }));
    expect(attr()).toBe('light');
    stop();
  });

  it('follows a light OS once the user picks system', () => {
    mockOs(false);
    chooseAppearance('system');
    expect(attr()).toBe('light');
    startAppearance();
    expect(attr()).toBe('light');
  });

  it('keeps an explicit light choice across restarts', () => {
    mockOs(true);
    chooseAppearance('light');
    document.documentElement.removeAttribute('data-theme');
    startAppearance();
    expect(attr()).toBe('light');
  });

  it('ignores a stored value it does not know', () => {
    mockOs(false);
    localStorage.setItem('pd-theme', 'sepia');
    expect(currentAppearance()).toBe('dark');
  });
});
