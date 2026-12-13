// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import '../i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const companiesList = vi.fn();
const locationsList = vi.fn();
const groupsList = vi.fn();
const companiesDelete = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    companies: { list: (...a: unknown[]) => companiesList(...a), delete: (...a: unknown[]) => companiesDelete(...a) },
    locations: { list: (...a: unknown[]) => locationsList(...a) },
    groups: { list: (...a: unknown[]) => groupsList(...a) },
  },
  ApiError: class ApiError extends Error {},
}));

const auth = vi.hoisted(() => ({ accessToken: 'test-token', role: 'admin' }));
vi.mock('../auth/useAuth', () => ({
  useAuth: () => auth,
}));

import { OrgTree, type OrgNode } from './OrgTree';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const flush = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function mount(onSelect = vi.fn(), selected: OrgNode = { type: 'all' }) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <NotifyProvider>
        <ConfirmProvider>
          <OrgTree selected={selected} onSelect={onSelect} machineCounts={{}} />
        </ConfirmProvider>
      </NotifyProvider>,
    );
  });
  await flush();
  return onSelect;
}

const items = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const row = (name: string) => items().find(el => el.getAttribute('aria-label') === name)!;
const press = async (el: HTMLElement, key: string) => {
  await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
  await flush();
};

beforeEach(() => {
  companiesList.mockResolvedValue([{ id: 'c1', name: 'Acme' }, { id: 'c2', name: 'Globex' }]);
  locationsList.mockResolvedValue([{ id: 'l1', name: 'Paris' }]);
  groupsList.mockResolvedValue([]);
  companiesDelete.mockResolvedValue(undefined);
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('OrgTree keyboard access', () => {
  it('is a tree of focusable items with a single tab stop', async () => {
    await mount();
    expect(document.querySelector('[role="tree"]')).not.toBeNull();
    expect(items().map(el => el.getAttribute('aria-label'))).toEqual(['All', 'Acme', 'Globex']);
    expect(items().filter(el => el.tabIndex === 0)).toHaveLength(1);
    expect(row('Acme').getAttribute('aria-expanded')).toBe('false');
    expect(row('All').getAttribute('aria-selected')).toBe('true');
  });

  it('moves focus with the arrow keys and Home/End', async () => {
    await mount();
    row('All').focus();
    await press(row('All'), 'ArrowDown');
    expect(document.activeElement).toBe(row('Acme'));
    expect(row('Acme').tabIndex).toBe(0);
    await press(row('Acme'), 'End');
    expect(document.activeElement).toBe(row('Globex'));
    await press(row('Globex'), 'Home');
    expect(document.activeElement).toBe(row('All'));
  });

  it('expands with ArrowRight, steps into the branch, and comes back with ArrowLeft', async () => {
    await mount();
    row('Acme').focus();
    await press(row('Acme'), 'ArrowRight');
    expect(locationsList).toHaveBeenCalledWith('test-token', 'c1');
    expect(row('Acme').getAttribute('aria-expanded')).toBe('true');
    expect(row('Paris').getAttribute('aria-level')).toBe('2');

    await press(row('Acme'), 'ArrowRight');
    expect(document.activeElement).toBe(row('Paris'));
    await press(row('Paris'), 'ArrowLeft');
    expect(document.activeElement).toBe(row('Acme'));
    await press(row('Acme'), 'ArrowLeft');
    expect(row('Acme').getAttribute('aria-expanded')).toBe('false');
    expect(row('Paris')).toBeUndefined();
  });

  it('selects the focused node with Enter, as a click does', async () => {
    const onSelect = await mount();
    row('Globex').focus();
    await press(row('Globex'), 'Enter');
    expect(onSelect).toHaveBeenCalledWith({ type: 'company', id: 'c2' });
  });

  it('keeps rename, add and delete in the DOM as real buttons inside each row', async () => {
    await mount();
    const acme = row('Acme');
    const labels = [...acme.querySelectorAll('button')].map(b => b.getAttribute('aria-label'));
    expect(labels).toEqual(['Add location', 'Rename', 'Delete']);
    expect(acme.querySelector('.pd-tree-actions')).not.toBeNull();
  });

  it('starts a rename with F2 and gives focus back to the row on Escape', async () => {
    await mount();
    row('Acme').focus();
    await press(row('Acme'), 'F2');
    const field = row('Acme').querySelector<HTMLInputElement>('input[aria-label="Rename"]');
    expect(field).not.toBeNull();
    expect(field!.value).toBe('Acme');

    await press(field!, 'Escape');
    expect(row('Acme').querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(row('Acme'));
  });

  it('asks before deleting on the Delete key', async () => {
    await mount();
    row('Acme').focus();
    await press(row('Acme'), 'Delete');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="confirm-accept"]')!.click(); });
    await flush();
    expect(companiesDelete).toHaveBeenCalledWith('test-token', 'c1');
    expect(row('Acme')).toBeUndefined();
  });
});
