// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DisplaySettings } from './DisplaySettings';
import { DEFAULT_SETTINGS } from '../types';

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

const option = (value: string) => {
  // The toolbar options are the only radios whose label key names them.
  const radios = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'));
  return radios.find(r => r.textContent === `settings:display.toolbarPosition.${value}`)!;
};

describe('DisplaySettings toolbar position', () => {
  it('offers the four edges, with the stored one checked', () => {
    render(<DisplaySettings settings={{ ...DEFAULT_SETTINGS, toolbar_position: 'left' }} updateSetting={() => {}} />);
    for (const p of ['top', 'left', 'bottom', 'right']) expect(option(p)).toBeDefined();
    expect(option('left').getAttribute('aria-checked')).toBe('true');
    expect(option('top').getAttribute('aria-checked')).toBe('false');
  });

  it('shows the top as checked when the stored value is empty or unknown', () => {
    render(<DisplaySettings settings={{ ...DEFAULT_SETTINGS, toolbar_position: '' }} updateSetting={() => {}} />);
    expect(option('top').getAttribute('aria-checked')).toBe('true');
  });

  it('saves the picked edge into the toolbar_position setting', () => {
    const updateSetting = vi.fn();
    render(<DisplaySettings settings={DEFAULT_SETTINGS} updateSetting={updateSetting} />);
    act(() => { option('right').click(); });
    expect(updateSetting).toHaveBeenCalledWith('toolbar_position', 'right');
  });
});
