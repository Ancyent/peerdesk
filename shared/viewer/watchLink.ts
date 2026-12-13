/** How long a link may be silent before it counts as lost. A Wi-Fi roam or a
 *  dropped packet burst reads as "disconnected" and comes back by itself. */
export const LINK_GRACE_MS = 5_000;

export type LinkEvent = 'up' | 'lost';

/** Reports a peer connection coming up and going away. Returns a function that
 *  stops watching; closing the connection on purpose must call it first. */
export function watchLink(
  pc: RTCPeerConnection, on: (e: LinkEvent) => void,
  /** A channel of it: once open, data has come through. */
  channel?: RTCDataChannel, graceMs: number = LINK_GRACE_MS,
): () => void {
  let up = false;
  let lost = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const gone = () => {
    clearTimeout(timer);
    timer = undefined;
    if (lost) return;
    lost = true;
    up = false;
    on('lost');
  };
  // The route alone is not enough: the two ends still have to agree on keys,
  // and nothing is seen or sent until then. Not every webview keeps
  // `connectionState` up to date, so an open channel counts too, and the route
  // is believed only where there is nothing better to ask.
  const usable = () => pc.connectionState === 'connected' || channel?.readyState === 'open'
    || ((!pc.connectionState || pc.connectionState === 'new') && ['connected', 'completed'].includes(pc.iceConnectionState));
  const check = () => {
    const states: string[] = [pc.connectionState, pc.iceConnectionState];
    if (states.includes('failed')) {
      gone();
    } else if (states.includes('disconnected')) {
      timer ??= setTimeout(gone, graceMs);
    } else if (usable()) {
      clearTimeout(timer);
      timer = undefined;
      lost = false;
      if (!up) { up = true; on('up'); }
    }
  };

  pc.addEventListener('connectionstatechange', check);
  pc.addEventListener('iceconnectionstatechange', check);
  channel?.addEventListener('open', check);
  return () => {
    clearTimeout(timer);
    pc.removeEventListener('connectionstatechange', check);
    pc.removeEventListener('iceconnectionstatechange', check);
    channel?.removeEventListener('open', check);
  };
}
