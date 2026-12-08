// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const list = vi.fn();
const locationsList = vi.fn();
const groupsList = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    companies: { list: (...a: unknown[]) => list(...a) },
    locations: { list: (...a: unknown[]) => locationsList(...a) },
    groups: { list: (...a: unknown[]) => groupsList(...a) },
  },
  ApiError: class ApiError extends Error {},
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ accessToken: 'test-token' }),
}));

import { TreePicker } from './TreePicker';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function flush() {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <NotifyProvider>
        <TreePicker value={null} onChange={() => {}} />
      </NotifyProvider>,
    );
  });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('TreePicker load failures', () => {
  it('shows an error toast when the company list fails to load, instead of silently rendering an empty tree', async () => {
    // Before the fix, this rejection was swallowed by `.catch(() => [])`:
    // the popover would just show "No organizations found", which reads to
    // the admin as "this account genuinely has no org tree" rather than
    // "the request failed".
    list.mockRejectedValue(new Error('network down'));

    mount();
    const trigger = document.querySelector('button')!;
    await act(async () => { trigger.click(); });
    await flush();

    expect(document.body.textContent).toContain('Could not load the list');
  });

  it('shows an error toast when a location list fails to load, even when the company list itself succeeds', async () => {
    list.mockResolvedValue([{ id: 'co1', name: 'Client A' }]);
    locationsList.mockRejectedValue(new Error('network down'));
    groupsList.mockResolvedValue([]);

    mount();
    const trigger = document.querySelector('button')!;
    await act(async () => { trigger.click(); });
    await flush();

    expect(document.body.textContent).toContain('Could not load the list');
  });
});

describe('TreePicker keyboard', () => {
  function mountWith(onChange: (n: unknown) => void) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(
        <NotifyProvider>
          <TreePicker value={null} onChange={onChange} />
        </NotifyProvider>,
      );
    });
  }

  const press = async (el: Element, key: string) => {
    await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
  };

  it('is a combobox over a listbox, and the arrow keys and Enter pick an option', async () => {
    list.mockResolvedValue([{ id: 'co1', name: 'Client A' }]);
    locationsList.mockResolvedValue([{ id: 'l1', name: 'Paris' }]);
    groupsList.mockResolvedValue([]);
    const onChange = vi.fn();
    mountWith(onChange);

    const trigger = document.querySelector('button')!;
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    await act(async () => { trigger.click(); });
    await flush();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const search = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
    const options = [...document.querySelectorAll('[role="listbox"] [role="option"]')];
    expect(options.map(o => o.textContent)).toEqual(['No organization', '🏢Client A', '📍Paris']);
    expect(search.getAttribute('aria-activedescendant')).toBe(options[0].id);

    await press(search, 'ArrowDown');
    await press(search, 'ArrowDown');
    expect(search.getAttribute('aria-activedescendant')).toBe(options[2].id);
    await press(search, 'Enter');

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'location', name: 'Paris' }));
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    list.mockResolvedValue([]);
    mountWith(vi.fn());
    const trigger = document.querySelector('button')!;
    await act(async () => { trigger.click(); });
    await flush();
    await press(document.querySelector('[role="combobox"]')!, 'Escape');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
