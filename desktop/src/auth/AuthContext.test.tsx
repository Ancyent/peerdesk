// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AuthProvider, useAuth } from './AuthContext';

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => { localStorage.clear(); host = document.createElement('div'); document.body.appendChild(host); });
afterEach(() => { act(() => { root?.unmount(); }); host.remove(); vi.restoreAllMocks(); });

function Probe({ onReady }: { onReady: (a: ReturnType<typeof useAuth>) => void }) {
  const auth = useAuth();
  onReady(auth);
  return <div>{auth.user ? auth.user.email : 'anonymous'}</div>;
}

function mount(sessionActive = false) {
  let latest!: ReturnType<typeof useAuth>;
  act(() => {
    root = createRoot(host);
    root.render(
      <AuthProvider serverUrl="http://server.example" sessionActive={sessionActive}>
        <Probe onReady={a => { latest = a; }} />
      </AuthProvider>,
    );
  });
  return () => latest;
}

function stubHappyPath() {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) =>
    String(url).endsWith('/auth/login')
      ? ({ ok: true, json: async () => ({ access_token: 'a', refresh_token: 'r' }) } as Response)
      : ({ ok: true, json: async () => ({ id: '1', email: 'ana@example.com', name: 'Ana' }) } as Response)));
}

describe('desktop AuthContext', () => {
  it('starts anonymous', () => {
    mount();
    expect(host.textContent).toBe('anonymous');
  });

  it('stores tokens and exposes the user after a successful sign-in', async () => {
    stubHappyPath();
    const auth = mount();
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    expect(host.textContent).toBe('ana@example.com');
    expect(auth().accessToken).toBe('a');
  });

  it('clears everything on sign-out', async () => {
    stubHappyPath();
    const auth = mount();
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    act(() => { auth().signOut(); });
    expect(host.textContent).toBe('anonymous');
    expect(auth().accessToken).toBeNull();
  });

  it('rejects a bad sign-in and stays anonymous', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) } as Response)));
    const auth = mount();
    await act(async () => { await expect(auth().signIn('ana@example.com', 'wrong')).rejects.toThrow(); });
    expect(host.textContent).toBe('anonymous');
  });

  it('keeps the session while a remote session is live, however idle the window is', async () => {
    // The assertion that stops a support session dying at the 24-hour mark for
    // a user who was working the whole time — inside the remote screen, where
    // this app sees no events at all.
    vi.useFakeTimers();
    stubHappyPath();
    const auth = mount(true); // sessionActive
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    await act(async () => { vi.advanceTimersByTime(25 * 60 * 60 * 1000); });
    expect(host.textContent).toBe('ana@example.com');
    vi.useRealTimers();
  });

  it('signs out after the idle threshold with no session and no interaction', async () => {
    vi.useFakeTimers();
    stubHappyPath();
    const auth = mount(false);
    await act(async () => { await auth().signIn('ana@example.com', 'pw'); });
    await act(async () => { vi.advanceTimersByTime(25 * 60 * 60 * 1000); });
    expect(host.textContent).toBe('anonymous');
    vi.useRealTimers();
  });
});
