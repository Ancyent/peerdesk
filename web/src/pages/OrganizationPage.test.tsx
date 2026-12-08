// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const list = vi.fn();

vi.mock('../api/client', () => ({
  api: { machines: { list: (...a: unknown[]) => list(...a), clearSavedPassword: vi.fn() } },
  ApiError: class ApiError extends Error {},
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ accessToken: 'test-token', role: 'member' }),
}));

import { OrganizationPage } from './OrganizationPage';

const MACHINE = {
  id: 'm1', name: 'srv-one', peer_id: '111222333', is_online: true, os: 'Linux',
  has_saved_password: false, company_id: null, location_id: null, group_id: null,
  agent_version: '0.6.15', auto_update: true, update_check_interval: '24h',
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <NotifyProvider>
        <OrganizationPage onConnect={() => {}} orgNode={{ type: 'all' }} />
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

describe('OrganizationPage', () => {
  it('shows a loading state, not the empty state, while the list is in flight', async () => {
    let resolve!: (v: unknown[]) => void;
    list.mockReturnValue(new Promise(r => { resolve = r; }));
    mount();

    expect(container!.textContent).toContain('Loading...');
    expect(container!.textContent).not.toContain('No machines in this section.');

    await act(async () => { resolve([]); });
    expect(container!.textContent).not.toContain('Loading...');
    expect(container!.textContent).toContain('No machines in this section.');
  });

  it('lays the cards out in the same grid as the Machines page', async () => {
    list.mockResolvedValue([MACHINE]);
    mount();
    await act(async () => {});
    const card = container!.querySelector('[data-pd-machine]')!;
    expect((card.parentElement as HTMLElement).style.display).toBe('grid');
    expect(container!.querySelector('h2')!.textContent).toBe('All machines');
  });
});
