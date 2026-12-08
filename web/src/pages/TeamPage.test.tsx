// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ConfirmProvider, NotifyProvider } from '@pd/ui';
import '../i18n';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const members = vi.fn();
const invitations = vi.fn();
const setRole = vi.fn();
const removeMember = vi.fn();
const revokeInvite = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    team: {
      members: (...a: unknown[]) => members(...a),
      invitations: (...a: unknown[]) => invitations(...a),
      setRole: (...a: unknown[]) => setRole(...a),
      removeMember: (...a: unknown[]) => removeMember(...a),
      revokeInvite: (...a: unknown[]) => revokeInvite(...a),
      invite: vi.fn(),
    },
  },
  ApiError: class ApiError extends Error {},
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({ accessToken: 'test-token' }),
}));

vi.mock('../components/MemberAccessEditor', () => ({ MemberAccessEditor: () => null }));

import { TeamPage } from './TeamPage';

const MEMBER = { membership_id: 'ms1', name: 'Ana', email: 'ana@example.com', role: 'member', created_at: '2026-01-01T00:00:00Z' };
const INVITE = { id: 'inv1', email: 'bob@example.com', role: 'member', expires_at: '2026-12-31T00:00:00Z' };

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <NotifyProvider>
        <ConfirmProvider>
          <TeamPage />
        </ConfirmProvider>
      </NotifyProvider>,
    );
  });
}

const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
const toast = () => document.querySelector('[data-testid="toast"]')?.textContent ?? '';

beforeEach(() => {
  members.mockResolvedValue([MEMBER]);
  invitations.mockResolvedValue([INVITE]);
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('TeamPage', () => {
  it('labels the invite field and every role select', async () => {
    await mount();
    const email = container!.querySelector<HTMLInputElement>('input[type="email"]')!;
    expect(email.labels?.[0]?.textContent).toBe('Invitation email');
    const selects = [...container!.querySelectorAll('select')].map(s => s.getAttribute('aria-label'));
    expect(selects).toEqual(['Role for the invitation', 'Role of Ana']);
  });

  it('confirms a role change with a toast', async () => {
    setRole.mockResolvedValue({ ...MEMBER, role: 'admin' });
    await mount();
    const select = container!.querySelector<HTMLSelectElement>('select[aria-label="Role of Ana"]')!;
    await act(async () => {
      select.value = 'admin';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(setRole).toHaveBeenCalledWith('test-token', 'ms1', 'admin');
    expect(toast()).toContain('Role changed');
  });

  it('confirms a removed member with a toast', async () => {
    removeMember.mockResolvedValue(undefined);
    await mount();
    await act(async () => { button('Remove').click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="confirm-accept"]')!.click(); });
    expect(removeMember).toHaveBeenCalledWith('test-token', 'ms1');
    expect(toast()).toContain('Member removed');
    expect(container!.textContent).not.toContain('ana@example.com');
  });

  it('confirms a revoked invitation with a toast', async () => {
    revokeInvite.mockResolvedValue(undefined);
    await mount();
    await act(async () => { button('Revoke').click(); });
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="confirm-accept"]')!.click(); });
    expect(revokeInvite).toHaveBeenCalledWith('test-token', 'inv1');
    expect(toast()).toContain('Invitation revoked');
  });
});
