/** Turns browser wheel events into the scroll steps the agent expects.
 *
 *  The agent hands its scroll deltas straight to the OS as wheel clicks
 *  ("notches"), the unit the touch gestures send. A browser wheel event
 *  reports pixels instead: about 100 per notch on Windows, 53 or 120 on
 *  Linux, a few at a time from a touchpad. Sent raw, one notch scrolled the
 *  host by a hundred notches.
 *
 *  Pixels are summed until they make a whole step, and the remainder is kept
 *  for the next event, so a touchpad's trickle of small deltas still scrolls,
 *  at a pace that follows the fingers. */

/** Pixels per step. Below the Windows notch so one notch is never lost. */
export const PX_PER_STEP = 80;
/** Lines per step when the browser reports lines (Firefox: 3 per notch). */
export const LINES_PER_STEP = 3;

const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

export class WheelSteps {
  private accX = 0;
  private accY = 0;

  /** `deltaMode` as on WheelEvent: 0 pixels, 1 lines, 2 pages. Returns the
   *  whole steps to send now, or null when there are none yet. */
  push(deltaX: number, deltaY: number, deltaMode = 0): { dx: number; dy: number } | null {
    const unit = deltaMode === DOM_DELTA_PAGE ? 1 : deltaMode === DOM_DELTA_LINE ? LINES_PER_STEP : PX_PER_STEP;
    // A change of direction drops what was left over from the other way.
    if (Math.sign(deltaX) !== Math.sign(this.accX)) this.accX = 0;
    if (Math.sign(deltaY) !== Math.sign(this.accY)) this.accY = 0;
    this.accX += deltaX / unit;
    this.accY += deltaY / unit;
    const dx = Math.trunc(this.accX);
    const dy = Math.trunc(this.accY);
    this.accX -= dx;
    this.accY -= dy;
    return dx !== 0 || dy !== 0 ? { dx, dy } : null;
  }
}
