import { useCallback, useEffect, useRef } from 'react';

/** One socket to the signaling server, opened when there is something to say.
 *
 *  Both viewers used to open it with the screen and keep it. A socket that died
 *  while someone typed a password then swallowed the request, and the screen
 *  waited for an answer that could not come. Here a send on a dead socket opens
 *  a new one, and `onDown` reports every close that this side did not ask for. */
export function useSignaling<M extends { type: string }>(
  url: string,
  onMessage: (msg: M) => void,
  onDown?: () => void,
  onOpen?: () => void,
) {
  const wsRef = useRef<WebSocket | null>(null);
  const queueRef = useRef<string[]>([]);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;
  const onDownRef = useRef(onDown);
  onDownRef.current = onDown;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  /** Closes the socket and forgets what was queued for it. */
  const close = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    queueRef.current = [];
    ws?.close();
  }, []);

  const open = useCallback(() => {
    const ws = new WebSocket(url);
    wsRef.current = ws;
    // Events of a socket that has been replaced say nothing about this one.
    const current = () => wsRef.current === ws;
    ws.onopen = () => {
      if (!current()) return;
      const queued = queueRef.current;
      queueRef.current = [];
      for (const payload of queued) ws.send(payload);
      onOpenRef.current?.();
    };
    ws.onmessage = (e) => {
      if (!current()) return;
      let msg: M;
      try {
        msg = JSON.parse(e.data as string) as M;
      } catch {
        console.warn('Ignoring malformed signaling message');
        return;
      }
      onMessageRef.current(msg);
    };
    // An error is always followed by a close, but not at once everywhere.
    ws.onerror = ws.onclose = () => {
      if (!current()) return;
      close();
      onDownRef.current?.();
    };
  }, [url, close]);

  useEffect(() => close, [url, close]);

  const isOpen = useCallback(() => wsRef.current?.readyState === WebSocket.OPEN, []);

  const send = useCallback((msg: M) => {
    const payload = JSON.stringify(msg);
    const state = wsRef.current?.readyState;
    if (state === WebSocket.OPEN) { wsRef.current!.send(payload); return; }
    if (state !== WebSocket.CONNECTING) { close(); open(); }
    queueRef.current.push(payload); // flushed on open
  }, [open, close]);

  return { send, close, isOpen };
}
