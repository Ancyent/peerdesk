/** How long a link may be silent before it counts as lost. A Wi-Fi roam or a
 *  dropped packet burst reads as "disconnected" and comes back by itself. */
export const LINK_GRACE_MS = 5_000;

export type LinkEvent = 'up' | 'lost';

/** Reports a peer connection coming up and going away. Returns a function that
 *  stops watching; closing the connection on purpose must call it first. */
export function watchLink(
  pc: RTCPeerConnection, on: (e: LinkEvent) => void, graceMs: number = LINK_GRACE_MS,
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
  const check = () => {
    // Both are read: not every webview keeps the newer one up to date.
    const states: string[] = [pc.connectionState, pc.iceConnectionState];
    if (states.includes('failed')) {
      gone();
    } else if (states.includes('disconnected')) {
      timer ??= setTimeout(gone, graceMs);
    } else if (states.includes('connected') || states.includes('completed')) {
      clearTimeout(timer);
      timer = undefined;
      lost = false;
      if (!up) { up = true; on('up'); }
    }
  };

  pc.addEventListener('connectionstatechange', check);
  pc.addEventListener('iceconnectionstatechange', check);
  return () => {
    clearTimeout(timer);
    pc.removeEventListener('connectionstatechange', check);
    pc.removeEventListener('iceconnectionstatechange', check);
  };
}
