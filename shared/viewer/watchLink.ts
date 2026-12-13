/** How long a link may be silent before it counts as lost. A Wi-Fi roam or a
 *  dropped packet burst reads as "disconnected" and comes back by itself. */
export const LINK_GRACE_MS = 5_000;

/** How often the link is asked whether anything came in. */
export const PULSE_MS = 1_000;
/** This many times in a row nothing did: it is gone. Both ends check on each
 *  other every two or three seconds even when the screen stands still, and the
 *  browser itself takes some 15 s to call a dead link disconnected. */
export const SILENT_PULSES = 6;

/** Everything the other end sent so far, or null where the webview does not
 *  say. */
async function received(pc: RTCPeerConnection): Promise<number | null> {
  let sum: number | null = null;
  (await pc.getStats()).forEach((r) => {
    if (r.type !== 'candidate-pair') return;
    for (const n of [r.bytesReceived, r.requestsReceived, r.responsesReceived]) {
      if (typeof n === 'number') sum = (sum ?? 0) + n;
    }
  });
  return sum;
}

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

  let heard: number | null = null;
  let silent = 0;
  const pulse = setInterval(() => {
    if (!up) return;
    received(pc).then((now) => {
      // Nothing to go by.
      if (!now || !up) return;
      silent = now === heard ? silent + 1 : 0;
      heard = now;
      if (silent >= SILENT_PULSES) gone();
    }).catch(() => { /* closed while asking */ });
  }, PULSE_MS);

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
      if (!up) { up = true; silent = 0; on('up'); }
    }
  };

  pc.addEventListener('connectionstatechange', check);
  pc.addEventListener('iceconnectionstatechange', check);
  channel?.addEventListener('open', check);
  return () => {
    clearTimeout(timer);
    clearInterval(pulse);
    pc.removeEventListener('connectionstatechange', check);
    pc.removeEventListener('iceconnectionstatechange', check);
    channel?.removeEventListener('open', check);
  };
}
