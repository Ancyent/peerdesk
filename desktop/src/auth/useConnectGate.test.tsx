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
afterEach(() => { act(() => { root?.unmount(); }); root = null; host.remove(); vi.restoreAllMocks(); });

function Probe({ canConnect, signIn, openSession, onReady }: {
  canConnect: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  openSession: (peerId: string) => void;
  onReady: (gate: ReturnType<typeof useConnectGate>) => void;
}) {
  const gate = useConnectGate(canConnect, signIn, openSession);
  onReady(gate);
  return null;
}

function mount(
  canConnect: boolean,
  signIn: (email: string, password: string) => Promise<void>,
  openSession: (peerId: string) => void,
) {
  let latest!: ReturnType<typeof useConnectGate>;
  const draw = (can: boolean) => act(() => {
    root ??= createRoot(host);
    root.render(<Probe canConnect={can} signIn={signIn} openSession={openSession} onReady={g => { latest = g; }} />);
  });
  draw(canConnect);
  return { gate: () => latest, redraw: draw };
}

describe('useConnectGate', () => {
  // The case people hit: set up with a server, nobody signed in, the ID and
  // the machine's password known. The machine asks; no account does.
  it('opens the session at once when a server is known, signed in or not', () => {
    const openSession = vi.fn();
    const { gate } = mount(true, async () => {}, openSession);
    act(() => { gate().requestConnect('123456789'); });
    expect(openSession).toHaveBeenCalledWith('123456789', undefined);
    expect(gate().pendingConnect).toBeNull();
  });

  it('holds the peer id while there is no server and nobody signed in', () => {
    const openSession = vi.fn();
    const { gate } = mount(false, async () => {}, openSession);
    act(() => { gate().requestConnect('123456789'); });
    expect(openSession).not.toHaveBeenCalled();
    expect(gate().pendingConnect).toBe('123456789');
  });

  // A phone told its server, or signed in, goes on to the machine it asked for.
  it('opens the held session once a server or an account is there', () => {
    const openSession = vi.fn();
    const { gate, redraw } = mount(false, async () => {}, openSession);
    act(() => { gate().requestConnect('123456789'); });
    redraw(true);
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(openSession).toHaveBeenCalledWith('123456789');
    expect(gate().pendingConnect).toBeNull();
  });

  // Submit credentials, then Cancel (or Esc, or the overlay) while the
  // request is still in flight: the sign-in that lands later must not open
  // the session that was given up.
  it('does not open a session cancelled while sign-in was still in flight', async () => {
    const openSession = vi.fn();
    let resolveSignIn!: () => void;
    const signIn = vi.fn(() => new Promise<void>(resolve => { resolveSignIn = resolve; }));
    const { gate, redraw } = mount(false, signIn, openSession);
    act(() => { gate().requestConnect('123456789'); });

    let pending!: Promise<void>;
    act(() => { pending = gate().handleSignIn('ana@example.com', 'right'); });
    act(() => { gate().cancel(); }); // Cancel lands before the request resolves.
    await act(async () => { resolveSignIn(); await pending; });
    redraw(true); // Signed in now.

    expect(openSession).not.toHaveBeenCalled();
    expect(gate().pendingConnect).toBeNull();
  });
});
