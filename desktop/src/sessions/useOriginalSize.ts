import { useEffect, useState } from 'react';

interface Size { width: number; height: number }

/** A picture sent smaller has the same shape, give or take the rounding. */
const sameShape = (a: Size, b: Size) => Math.abs(a.width / a.height - b.width / b.height) < 0.02;

/** The remote screen's size in this page's pixels, one to one with the
 *  display's own, whatever size the picture is sent in. Null while unknown or
 *  not asked for. */
export function useOriginalSize(video: { current: HTMLVideoElement | null }, wanted: boolean, stream: MediaStream | null, display?: Size) {
  const [size, setSize] = useState<Size | null>(null);
  const { width, height } = display ?? { width: 0, height: 0 };
  useEffect(() => {
    const v = video.current;
    if (!wanted || !v) { setSize(null); return; }
    const read = () => {
      const scale = window.devicePixelRatio || 1;
      const sent = { width: v.videoWidth, height: v.videoHeight };
      // Just switched: the picture may still be the other screen's.
      const own = width && height && sameShape({ width, height }, sent) ? { width, height } : sent;
      setSize(sent.width ? { width: own.width / scale, height: own.height / scale } : null);
    };
    read();
    // `resize`: another display, another picture, or the first frame. The
    // window's: it moved to a screen with another scale.
    v.addEventListener('resize', read);
    window.addEventListener('resize', read);
    return () => { v.removeEventListener('resize', read); window.removeEventListener('resize', read); };
  }, [video, wanted, stream, width, height]);
  return size;
}
