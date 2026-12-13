import { useCallback, useRef, useState } from 'react';
import type { SessionStart } from '../types';

/** Gates opening a session behind sign-in, and survives a cancel that lands
 *  while the sign-in request is still in flight.
 *
 *  `pendingConnect` (state) is what the modal renders from. `pendingConnectRef`
 *  is what `handleSignIn` reads once `signIn` resolves — not the `peerId`
 *  argument closed over at call time, because that capture is a `const` from
 *  the render that started the request: it is always truthy inside its own
 *  closure and can never observe a `cancel()` that runs later, in a
 *  different render. The ref is the one piece of state both the cancel path
 *  and the async continuation can actually see live. */
export function useConnectGate(
  user: unknown,
  signIn: (email: string, password: string, code?: string) => Promise<void>,
  openSession: (peerId: string, start?: SessionStart) => void,
) {
  const [pendingConnect, setPendingConnect] = useState<string | null>(null);
  const pendingConnectRef = useRef<string | null>(null);

  const requestConnect = useCallback((peerId: string, start?: SessionStart) => {
    if (!user) {
      pendingConnectRef.current = peerId;
      setPendingConnect(peerId);
      return;
    }
    openSession(peerId, start);
  }, [user, openSession]);

  // Fires on Cancel, Esc, and an overlay click alike (Modal routes all three
  // to onClose). Clearing the ref here is what makes a cancel during an
  // in-flight sign-in actually stick.
  const cancel = useCallback(() => {
    pendingConnectRef.current = null;
    setPendingConnect(null);
  }, []);

  const handleSignIn = useCallback(async (email: string, password: string, code?: string) => {
    await signIn(email, password, code);
    const peerId = pendingConnectRef.current;
    if (peerId) {
      pendingConnectRef.current = null;
      setPendingConnect(null);
      openSession(peerId);
    }
  }, [signIn, openSession]);

  return { pendingConnect, requestConnect, cancel, handleSignIn };
}
