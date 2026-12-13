// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import i18n from './i18n';
import { api, ApiError, type MachineOut } from './api/client';
import App from './App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('./theme/useThemeRuntime', () => ({ useThemeRuntime: () => {} }));
const auth = vi.hoisted(() => ({ user: { id: 'u' } as { id: string } | null, accessToken: 'tok', loading: false, role: 'member', activeAccountId: 'a' }));
vi.mock('./auth/useAuth', () => ({ useAuth: () => auth }));
vi.mock('./components/AppShell', () => ({ AppShell: () => <main>shell</main> }));
vi.mock('./pages/LoginPage', () => ({ LoginPage: () => <main>login</main> }));
vi.mock('./viewer/SessionPage', () => ({
  SessionPage: ({ machine, onClose }: { machine: MachineOut; onClose: () => void }) => <button onClick={onClose}>session {machine.name}</button>,
}));

let root: Root;
let host: HTMLDivElement;
const MACHINE = { id: 'm1', name: 'Reception PC' } as MachineOut;
const open = () => act(async () => { root.render(<App />); });
const named = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name)!;

beforeEach(async () => {
  await i18n.changeLanguage('en');
  auth.user = { id: 'u' };
  window.history.replaceState({}, '', '/viewer/m1');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe('a /viewer address', () => {
  it('opens its machine, and closing goes back to the list', async () => {
    vi.spyOn(api.machines, 'get').mockResolvedValue(MACHINE);
    await open();
    await act(async () => { named('session Reception PC').click(); });
    expect(host.textContent).toBe('shell');
    expect(window.location.pathname).toBe('/machines');
  });

  it('says there is no access to a machine the account cannot see', async () => {
    vi.spyOn(api.machines, 'get').mockRejectedValue(new ApiError(404, 'nope'));
    await open();
    expect(host.textContent).toContain('You do not have access to this machine');
    await act(async () => { named('Close').click(); });
    expect(host.textContent).toBe('shell');
  });

  it('can look again when the server did not answer', async () => {
    const get = vi.spyOn(api.machines, 'get').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(MACHINE);
    await open();
    expect(host.textContent).toContain('The PeerDesk server is not answering');
    await act(async () => { named('Try again').click(); });
    expect(get).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('session Reception PC');
  });

  it('does not leave one person\'s session open for the next', async () => {
    vi.spyOn(api.machines, 'get').mockResolvedValueOnce(MACHINE).mockRejectedValue(new ApiError(404, 'nope'));
    await open();
    auth.user = null;
    await open();
    expect(host.textContent).toBe('login');
    auth.user = { id: 'other' };
    await open();
    expect(host.textContent).not.toContain('session Reception PC');
  });
});
