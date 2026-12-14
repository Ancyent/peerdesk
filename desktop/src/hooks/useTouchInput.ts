import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, RefObject, TouchEvent as ReactTouchEvent } from 'react';
import {
  NO_ZOOM, SOFT_KEYBOARD_SENTINEL, TouchGestures, pressWith, pxToNorm, rearmSoftKeyboard, typedKeys, zoomBy,
  type GestureOutput, type Modifier, type TouchPoint,
} from '@pd/viewer';
import { canHost } from '../lib/platform';

/** Less than any on-screen keyboard, more than an address bar or a notch. */
const KEYBOARD_PX = 120;

type Send = (ev: Record<string, unknown>) => void;
type TouchLike = ArrayLike<{ identifier: number; clientX: number; clientY: number }>;

/** A phone or tablet: the primary pointer is a finger. */
export function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
}

function points(list: TouchLike): TouchPoint[] {
  return Array.from(list, t => ({ id: t.identifier, x: t.clientX, y: t.clientY }));
}

/** Touch control of the remote screen (see shared/viewer/touchGestures.ts)
 *  plus the phone's on-screen keyboard (shared/viewer/softKeyboard.ts), the
 *  modifiers it lacks, and there a closer look at the picture with two fingers.
 *
 *  `enabled` is false when the host refused input; every gesture and key is
 *  then dropped here, as the mouse handlers drop theirs. */
export function useTouchInput(videoRef: RefObject<HTMLVideoElement | null>, enabled: boolean, send: Send, stretched = false) {
  const sendRef = useRef(send);
  sendRef.current = send;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const stretchedRef = useRef(stretched);
  stretchedRef.current = stretched;

  // The picture's box, untouched by the zoom, and where its corner is now.
  const [zoom, setZoom] = useState(NO_ZOOM);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const zoomTo = useCallback((g: { factor: number; x: number; y: number; dx: number; dy: number }) => {
    const v = videoRef.current;
    if (!v) return;
    const box = { width: v.offsetWidth, height: v.offsetHeight };
    const picture = stretchedRef.current ? box : { width: v.videoWidth, height: v.videoHeight };
    zoomRef.current = zoomBy(zoomRef.current, g, box, picture);
    setZoom(zoomRef.current);
  }, [videoRef]);
  // Turned, or made smaller by the keyboard: the same part, within its new box.
  useEffect(() => {
    const v = videoRef.current;
    if (zoom.scale === 1 || !v || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => zoomTo({ factor: 1, x: 0, y: 0, dx: 0, dy: 0 }));
    watch.observe(v);
    return () => watch.disconnect();
  }, [videoRef, zoom.scale, zoomTo]);

  const gestures = useMemo(() => new TouchGestures((o: GestureOutput) => {
    // Looking closer is for whoever only watches, too.
    if (o.type === 'zoom') {
      const v = videoRef.current;
      if (!v) return;
      const r = v.getBoundingClientRect();
      const { x, y } = zoomRef.current;
      zoomTo({ ...o, x: o.x - (r.left - x), y: o.y - (r.top - y) });
      return;
    }
    if (!enabledRef.current) return;
    if (o.type === 'move') {
      const v = videoRef.current;
      if (!v) return;
      const r = v.getBoundingClientRect();
      const n = stretchedRef.current
        ? pxToNorm(o.x - r.left, o.y - r.top, r, r.width, r.height)
        : pxToNorm(o.x - r.left, o.y - r.top, r, v.videoWidth, v.videoHeight);
      if (n) sendRef.current({ type: 'mouse_move', x: n.x, y: n.y });
    } else if (o.type === 'down') {
      sendRef.current({ type: 'mouse_down', button: o.button });
    } else if (o.type === 'up') {
      sendRef.current({ type: 'mouse_up', button: o.button });
    } else {
      sendRef.current({ type: 'scroll', delta_x: o.dx, delta_y: o.dy });
    }
  }, canHost ? {} : { zoomed: () => zoomRef.current.scale > 1 }), [videoRef, zoomTo]);

  // The long-press needs a clock while a finger is down.
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useCallback(() => {
    if (timer.current) { clearInterval(timer.current); timer.current = null; }
  }, []);
  useEffect(() => stopTimer, [stopTimer]);

  const touchHandlers = {
    onTouchStart: (e: ReactTouchEvent) => {
      gestures.start(points(e.touches), Date.now());
      if (!timer.current) timer.current = setInterval(() => gestures.tick(Date.now()), 50);
    },
    onTouchMove: (e: ReactTouchEvent) => gestures.move(points(e.touches)),
    onTouchEnd: (e: ReactTouchEvent) => {
      // Stops the browser from also firing the emulated mouse events, which
      // would click a second time through the mouse handlers.
      if (e.cancelable) e.preventDefault();
      gestures.end(points(e.touches), Date.now());
      if (e.touches.length === 0) stopTimer();
    },
    onTouchCancel: () => { gestures.cancel(); stopTimer(); },
  };

  // On-screen keyboard: a hidden field that holds focus while it is open.
  const keyboardRef = useRef<HTMLTextAreaElement>(null);
  const prev = useRef(SOFT_KEYBOARD_SENTINEL);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  // For the next key only; see stickyKeys.ts.
  const [modifiers, setModifiers] = useState<ReadonlySet<Modifier>>(new Set());
  const modifiersRef = useRef(modifiers);
  const arm = (next: ReadonlySet<Modifier>) => { modifiersRef.current = next; setModifiers(next); };
  const press = (k: { key: string; code: string }) => {
    if (!enabledRef.current) return;
    for (const ev of pressWith(modifiersRef.current, k)) sendRef.current({ ...ev });
    if (modifiersRef.current.size) arm(new Set());
  };
  const toggleModifier = (m: Modifier) => {
    const next = new Set(modifiersRef.current);
    if (!next.delete(m)) next.add(m);
    // Win is also a key of its own.
    else if (m === 'Meta') { arm(next); press({ key: 'Meta', code: 'MetaLeft' }); return; }
    arm(next);
  };

  // Put away with the phone's own button the keyboard leaves the field focused,
  // but the page grows back.
  useEffect(() => {
    const field = keyboardRef.current;
    if (!keyboardOpen || !field) return;
    let [width, height] = [window.innerWidth, window.innerHeight];
    const resized = () => {
      if (window.innerWidth === width && window.innerHeight > height + KEYBOARD_PX) field.blur();
      [width, height] = [window.innerWidth, window.innerHeight];
    };
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, [keyboardOpen]);
  // No longer allowed to type.
  useEffect(() => { if (!enabled) keyboardRef.current?.blur(); }, [enabled]);

  const toggleKeyboard = useCallback(() => {
    const f = keyboardRef.current;
    if (!f) return;
    if (keyboardOpen) { f.blur(); return; }
    f.value = SOFT_KEYBOARD_SENTINEL;
    prev.current = SOFT_KEYBOARD_SENTINEL;
    f.focus();
  }, [keyboardOpen]);

  const keyboardField = {
    ref: keyboardRef,
    onFocus: () => setKeyboardOpen(true),
    onBlur: () => { setKeyboardOpen(false); arm(new Set()); },
    onInput: (e: FormEvent<HTMLTextAreaElement>) => {
      const f = e.currentTarget;
      typedKeys(prev.current, f.value).forEach(press);
      const next = rearmSoftKeyboard(f.value);
      if (next !== f.value) f.value = next;
      prev.current = next;
    },
  };

  return {
    touchHandlers, keyboardField, keyboardOpen, toggleKeyboard, modifiers, toggleModifier, zoom,
    pressKey: (name: string) => press({ key: name, code: name }),
    resetZoom: useCallback(() => setZoom(NO_ZOOM), []),
  };
}
