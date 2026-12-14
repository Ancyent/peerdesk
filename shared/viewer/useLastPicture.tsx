import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/** The new picture is taken as shown after this, where the webview cannot say. */
const NEW_PICTURE_MS = 5_000;

/** Keeps the last picture of a session that stopped.
 *
 *  Browsers paint a video black as soon as its connection closes, so what was
 *  on screen is copied first and lies over the video until a new picture comes.
 *
 *  `hold` has to run before the connection closes. `video` is read when it is
 *  needed, since the element comes and goes with the session. */
export function useLastPicture(video: () => HTMLVideoElement | null | undefined, connected: boolean, fit: 'contain' | 'fill' = 'contain'): {
  hold: () => void; picture: ReactNode;
} {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(video);
  latest.current = video;
  const heldRef = useRef(false);
  const [held, setHeldState] = useState(false);
  const setHeld = (on: boolean) => { heldRef.current = on; setHeldState(on); };

  const hold = useCallback(() => {
    const from = latest.current();
    const to = canvas.current;
    // Already held: the video has shown nothing since, and is black by now.
    if (heldRef.current || !from?.videoWidth || !to) return;
    to.width = from.videoWidth;
    to.height = from.videoHeight;
    const ctx = to.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(from, 0, 0);
    setHeld(true);
  }, []);

  useEffect(() => {
    const from = latest.current();
    if (!connected || !held) return;
    const drop = () => setHeld(false);
    const timer = setTimeout(drop, NEW_PICTURE_MS);
    const frame = from?.requestVideoFrameCallback?.(drop);
    return () => {
      clearTimeout(timer);
      if (frame !== undefined) from?.cancelVideoFrameCallback?.(frame);
    };
  }, [connected, held]);

  const style: CSSProperties = {
    position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: fit,
    pointerEvents: 'none', display: held ? 'block' : 'none',
  };
  return { hold, picture: <canvas ref={canvas} data-testid="last-picture" aria-hidden style={style} /> };
}
