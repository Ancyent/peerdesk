import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionStart } from '../types';

/** Holds a connection back only while there is no server to reach the machine
 *  through. With a server known, no account is needed: the machine itself asks
 *  for its password or for someone there to accept. Signed out on a phone that
 *  has no server yet, the peer id waits while the sign-in dialog asks for one,
 *  and the session opens as soon as either a server or an account is there.
 *
 *  `pendingConnect` (state) is what the dialog renders from.
 *  `pendingConnectRef` is what the opening effect reads: a cancel that lands
 *  while a sign-in request is still in flight clears it, and that is the one
 *  piece of state both the cancel and the later render can see live. */
export function useConnectGate(
  canConnect: boolean,
  signIn: (email: string, password: string, code?: string) => Promise<void>,
  openSession: (peerId: string, start?: SessionStart) => void,
) {
  const [pendingConnect, setPendingConnect] = useState<string | null>(null);
  const pendingConnectRef = useRef<string | null>(null);

  const requestConnect = useCallback((peerId: string, start?: SessionStart) => {
    if (!canConnect) {
      pendingConnectRef.current = peerId;
      setPendingConnect(peerId);
      return;
    }
    openSession(peerId, start);
  }, [canConnect, openSession]);

  // A server typed in, or an account signed into, lets the waiting one through.
  useEffect(() => {
    const peerId = pendingConnectRef.current;
    if (!canConnect || !peerId) return;
    pendingConnectRef.current = null;
    setPendingConnect(null);
    openSession(peerId);
  }, [canConnect, openSession]);

  // Fires on Cancel, Esc, and an overlay click alike (Modal routes all three
  // to onClose). Clearing the ref here is what makes a cancel during an
  // in-flight sign-in actually stick.
  const cancel = useCallback(() => {
    pendingConnectRef.current = null;
    setPendingConnect(null);
  }, []);

  const handleSignIn = useCallback(async (email: string, password: string, code?: string) => {
    await signIn(email, password, code);
  }, [signIn]);

  return { pendingConnect, requestConnect, cancel, handleSignIn };
}
