/** Looking closer at the remote screen on a small one. The picture is drawn
 *  `scale` times larger with its box's corner moved to (x, y). */
import type { Box } from './viewerGeom';

export interface Zoom { scale: number; x: number; y: number }
export const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };
export const MAX_ZOOM = 6;

/** The picture never leaves an edge of its box empty that it could fill; while
 *  it is smaller than the box it stays in the middle. */
function keepIn(at: number, scale: number, box: number, picture: number): number {
  const size = picture * scale;
  if (size <= box) return (box * (1 - scale)) / 2;
  const start = ((box - picture) / 2) * scale;
  return Math.min(-start, Math.max(box - size - start, at));
}

/** Two fingers at (x, y) in the box, having moved by (dx, dy) and spread by
 *  `factor`: what was under them still is. */
export function zoomBy(
  z: Zoom, g: { factor: number; x: number; y: number; dx: number; dy: number }, box: Box, video: Box,
): Zoom {
  const scale = Math.min(MAX_ZOOM, Math.max(1, z.scale * g.factor));
  if (scale === 1 || !video.width || !video.height || !box.width || !box.height) return NO_ZOOM;
  const k = scale / z.scale;
  const fit = Math.min(box.width / video.width, box.height / video.height);
  return {
    scale,
    x: keepIn(g.x - (g.x - g.dx - z.x) * k, scale, box.width, video.width * fit),
    y: keepIn(g.y - (g.y - g.dy - z.y) * k, scale, box.height, video.height * fit),
  };
}
