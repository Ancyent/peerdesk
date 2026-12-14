// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MachinesContext, type MachinesValue } from '../machines/MachinesContext';
import { AppShell } from './AppShell';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: { email: 'a@b.com', name: 'Ana' }, logout: vi.fn(), role: 'admin',
    accounts: [], activeAccountId: null, switchAccount: vi.fn(),
  }),
}));
vi.mock('../branding/BrandingContext', () => ({
  useBrandingContext: () => ({ brand_name: 'PeerDesk', logo_data_url: null }),
}));

const NO_MACHINES = {
  machines: [], places: [], status: 'ready', sorted: { usable: [], todo: { pending: [], rejected: [], inactive: [], uninstalled: [] } },
} as unknown as MachinesValue;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const realMatchMedia = window.matchMedia;

/** Pretend the viewport is (or is not) below the narrow breakpoint. */
function setNarrow(narrow: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: narrow && query.includes('max-width'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function render(onNavigate = vi.fn(), contextPanel?: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <MachinesContext.Provider value={NO_MACHINES}>
        <AppShell page="machines" onNavigate={onNavigate} contextPanel={contextPanel}><div>content</div></AppShell>
      </MachinesContext.Provider>,
    );
  });
}

const key = (target: EventTarget, k: string) =>
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  window.matchMedia = realMatchMedia;
});

describe('AppShell on a narrow screen', () => {
  const hamburger = () => document.querySelector<HTMLButtonElement>('button[aria-controls][aria-label="Navigation menu"]');
  const sidebar = () => document.querySelector<HTMLElement>('[data-testid="sidebar"]')!;

  it('has no menu button on a wide screen, and the sidebar stays in the flow', () => {
    setNarrow(false);
    render();
    expect(hamburger()).toBeNull();
    expect(sidebar().style.position).toBe('relative');
  });

  it('turns the sidebar into a drawer behind a labelled menu button', () => {
    setNarrow(true);
    render();
    const btn = hamburger();
    expect(btn).not.toBeNull();
    expect(btn!.getAttribute('aria-controls')).toBe(sidebar().id);
    expect(btn!.getAttribute('aria-expanded')).toBe('false');
    expect(sidebar().style.position).toBe('fixed');
    expect(sidebar().style.visibility).toBe('hidden');
  });

  it('opens and closes the drawer from the menu button', () => {
    setNarrow(true);
    render();
    act(() => { hamburger()!.click(); });
    expect(hamburger()!.getAttribute('aria-expanded')).toBe('true');
    expect(sidebar().style.visibility).toBe('visible');

    act(() => { hamburger()!.click(); });
    expect(hamburger()!.getAttribute('aria-expanded')).toBe('false');
    expect(sidebar().style.visibility).toBe('hidden');
  });

  it('closes the drawer on Escape and on a click on the backdrop', () => {
    setNarrow(true);
    render();
    act(() => { hamburger()!.click(); });
    key(document, 'Escape');
    expect(hamburger()!.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(hamburger());

    act(() => { hamburger()!.click(); });
    act(() => { document.querySelector<HTMLElement>('[data-testid="drawer-scrim"]')!.click(); });
    expect(hamburger()!.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes the drawer after navigating', () => {
    setNarrow(true);
    const onNavigate = vi.fn();
    render(onNavigate);
    act(() => { hamburger()!.click(); });
    act(() => { document.querySelector<HTMLAnchorElement>('a[href="/api-keys"]')!.click(); });
    expect(onNavigate).toHaveBeenCalledWith('api-keys');
    expect(hamburger()!.getAttribute('aria-expanded')).toBe('false');
  });

  it('folds the context panel above the content instead of a side column', () => {
    setNarrow(true);
    render(vi.fn(), <div data-testid="tree">tree</div>);
    const toggle = document.querySelector<HTMLButtonElement>('button[aria-controls][aria-expanded]:not([aria-label])')!;
    const panel = document.querySelector<HTMLElement>('[data-testid="context-panel"]')!;
    expect(toggle.textContent).toContain('Organization tree');
    expect(panel.style.display).toBe('none');
    // Hidden, not unmounted: the tree keeps its state while folded.
    expect(panel.querySelector('[data-testid="tree"]')).not.toBeNull();

    act(() => { toggle.click(); });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.style.display).toBe('flex');
  });
});

describe('AppShell account menu', () => {
  const trigger = () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
  const menu = () => document.querySelector('[role="menu"]');

  it('is a real button that reports its state', () => {
    render();
    expect(trigger().tagName).toBe('BUTTON');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    act(() => { trigger().click(); });
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(menu()).not.toBeNull();
    expect(menu()!.querySelectorAll('[role="menuitem"]').length).toBe(2);
  });

  it('closes on Escape and gives focus back to the trigger', () => {
    render();
    act(() => { trigger().click(); });
    key(document, 'Escape');
    expect(menu()).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger());
  });

  it('closes on a click outside it', () => {
    render();
    act(() => { trigger().click(); });
    act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    expect(menu()).toBeNull();
  });

  it('opens from the keyboard with focus on the first item, and arrows move through the items', () => {
    render();
    key(trigger(), 'ArrowDown');
    const items = [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(document.activeElement).toBe(items[0]);
    key(items[0], 'ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    key(items[1], 'ArrowDown');
    expect(document.activeElement).toBe(items[0]);
  });
});
