// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../i18n';

const grants = vi.fn();
const policy = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    team: { grants: (...a: unknown[]) => grants(...a), setGrants: vi.fn() },
    connect: { policy: (...a: unknown[]) => policy(...a) },
  },
  ApiError: class ApiError extends Error {},
}));
vi.mock('../auth/useAuth', () => ({ useAuth: () => ({ accessToken: 'tok' }) }));
// The tree loads its own data; what is under test here is only the wording.
vi.mock('./OrgTree', () => ({ OrgTree: () => null }));

import { MemberAccessEditor } from './MemberAccessEditor';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function render() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root!.render(<MemberAccessEditor membershipId="m-1" />); });
  await act(async () => { await new Promise(r => setTimeout(r, 0)); });
  return container.textContent ?? '';
}

beforeEach(() => { grants.mockResolvedValue([]); });
afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  vi.clearAllMocks();
});

describe('MemberAccessEditor explains what a grant does', () => {
  it('says grants also gate connecting when the server enforces them', async () => {
    policy.mockResolvedValue({ enforced: true });
    const text = await render();
    expect(text).toContain('even if they know its password');
    expect(text).not.toContain('does not prevent a direct connection');
  });

  it('says plainly that they do not, while enforcement is off', async () => {
    policy.mockResolvedValue({ enforced: false });
    const text = await render();
    expect(text).toContain('does not prevent a direct connection');
  });

  it('keeps the weaker claim when the server cannot be asked', async () => {
    policy.mockRejectedValue(new Error('offline'));
    const text = await render();
    expect(text).toContain('does not prevent a direct connection');
  });
});
