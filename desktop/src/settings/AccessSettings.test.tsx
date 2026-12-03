// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AccessSettings } from './AccessSettings';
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

function findByText(text: string): Element | null {
  const all = document.body.querySelectorAll('*');
  for (const el of Array.from(all)) {
    if (el.children.length === 0 && el.textContent === text) return el;
  }
  return null;
}

describe('AccessSettings', () => {
  it('offers the access mode and incoming-request controls', () => {
    render(<AccessSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} />);
    expect(findByText('settings:access.modes.full.label')).not.toBeNull();
    expect(findByText('settings:access.showApprovalDialog.label')).not.toBeNull();
    expect(findByText('home:serviceManaged')).toBeNull();
  });

  it('hides the controls behind the service notice when the service manages the host', () => {
    render(<AccessSettings settings={DEFAULT_SETTINGS} updateSetting={() => {}} managedByService="running" />);
    expect(findByText('home:serviceManaged')).not.toBeNull();
    for (const label of [
      'settings:access.modes.full.label',
      'settings:access.modes.noIncoming.label',
      'settings:access.showApprovalDialog.label',
      'settings:access.lockScreenAfterSession.label',
      'settings:access.autoDisconnect.label',
    ]) {
      expect(findByText(label)).toBeNull();
    }
  });
});
