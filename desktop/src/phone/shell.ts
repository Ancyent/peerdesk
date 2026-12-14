/** What only the Android app around the page can do; see
 *  src-tauri/android/MainActivity.kt. Absent in a browser and on desktops. */
export interface PhoneShell {
  /** The strips behind the clock and the navigation buttons. */
  bars(color: number, dark: boolean): void;
  /** The screen stays on. */
  keepAwake(on: boolean): void;
  /** The clock and the navigation buttons go away until swiped back. */
  immersive(on: boolean): void;
  copy(text: string): void;
  /** Empty when there is no text. */
  paste(): string;
}

export const phoneShell = (): PhoneShell | null =>
  (window as { PeerDeskShell?: PhoneShell }).PeerDeskShell ?? null;

/** The page's own colour behind the clock. */
export function paintBars(): void {
  const rgb = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g)?.slice(0, 3).map(Number);
  if (rgb?.length !== 3) return;
  const [r, g, b] = rgb.map(Math.round);
  phoneShell()?.bars((r << 16) | (g << 8) | b, r * 0.3 + g * 0.59 + b * 0.11 < 128);
}

export function startPhoneBars(): void {
  new MutationObserver(paintBars).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  paintBars();
}
