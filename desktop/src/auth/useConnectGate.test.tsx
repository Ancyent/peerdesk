// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useConnectGate } from './useConnectGate';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); });
afterEach(() => { act(() => { root?.unmount(); }); host.remove(); vi.restoreAllMocks(); });

function Probe({ user, signIn, openSession, onReady }: {
  user: unknown;
  signIn: (email: string, password: string) => Promise<void>;
  openSession: (peerId: string) => void;
  onReady: (gate: ReturnType<typeof useConnectGate>) => void;
}) {
  const gate = useConnectGate(user, signIn, openSession);
  onReady(gate);
  return null;
}

function mount(
  user: unknown,
  signIn: (email: string, password: string) => Promise<void>,
  openSession: (peerId: string) => void,
) {
  let latest!: ReturnType<typeof useConnectGate>;
  act(() => {
    root = createRoot(host);
    root.render(<Probe user={user} signIn={signIn} openSession={openSession} onReady={g => { latest = g; }} />);
  });
  return () => latest;
}

describe('useConnectGate', () => {
  it('opens the session immediately when already signed in', () => {
    const openSession = vi.fn();
    const gate = mount({ id: '1' }, async () => {}, openSession);
    act(() => { gate().requestConnect('123456789'); });
    expect(openSession).toHaveBeenCalledWith('123456789', undefined);
    expect(gate().pendingConnect).toBeNull();
  });

  it('parks the peer id and defers to sign-in when signed out', () => {
    const openSession = vi.fn();
    const gate = mount(null, async () => {}, openSession);
    act(() => { gate().requestConnect('123456789'); });
    expect(openSession).not.toHaveBeenCalled();
    expect(gate().pendingConnect).toBe('123456789');
  });

  // The mirror of the race test below: the ordinary, un-cancelled path must
  // still open the session once sign-in resolves, so the pair actually
  // discriminates a broken guard from one that just never opens anything.
  it('opens the parked session once sign-in resolves, with no cancel', async () => {
    const openSession = vi.fn();
    let resolveSignIn!: () => void;
    const signIn = vi.fn(() => new Promise<void>(resolve => { resolveSignIn = resolve; }));
    const gate = mount(null, signIn, openSession);
    act(() => { gate().requestConnect('123456789'); });

    let pending!: Promise<void>;
    act(() => { pending = gate().handleSignIn('ana@example.com', 'right'); });
    await act(async () => { resolveSignIn(); await pending; });

    expect(openSession).toHaveBeenCalledWith('123456789');
    expect(gate().pendingConnect).toBeNull();
  });

  // The bug this proves fixed: submit credentials, then Cancel (or Esc, or
  // the overlay — Modal routes all three to onCancel) while the sign-in
  // request is still in flight. A guard that reads a `const` captured at the
  // moment the request started can never see the later cancel, because that
  // capture is always truthy inside its own closure. openSession must not
  // fire once the in-flight request finally resolves.
  it('does not open a session cancelled while sign-in was still in flight', async () => {
    const openSession = vi.fn();
    let resolveSignIn!: () => void;
    const signIn = vi.fn(() => new Promise<void>(resolve => { resolveSignIn = resolve; }));
    const gate = mount(null, signIn, openSession);
    act(() => { gate().requestConnect('123456789'); });

    let pending!: Promise<void>;
    act(() => { pending = gate().handleSignIn('ana@example.com', 'right'); });
    act(() => { gate().cancel(); }); // Cancel lands before the request resolves.
    await act(async () => { resolveSignIn(); await pending; });

    expect(openSession).not.toHaveBeenCalled();
    expect(gate().pendingConnect).toBeNull();
  });
});
