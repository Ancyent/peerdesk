import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, RefObject, TouchEvent as ReactTouchEvent } from 'react';
import {
  SOFT_KEYBOARD_SENTINEL, TouchGestures, pxToNorm, rearmSoftKeyboard, typedKeys,
  type GestureOutput, type TouchPoint,
} from '@pd/viewer';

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
 *  plus the phone's on-screen keyboard (shared/viewer/softKeyboard.ts).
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

  const gestures = useMemo(() => new TouchGestures((o: GestureOutput) => {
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
  }), [videoRef]);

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
      e.preventDefault();
      gestures.end(points(e.touches), Date.now());
      if (e.touches.length === 0) stopTimer();
    },
    onTouchCancel: () => { gestures.cancel(); stopTimer(); },
  };

  // On-screen keyboard: a hidden field that holds focus while it is open.
  const keyboardRef = useRef<HTMLTextAreaElement>(null);
  const prev = useRef(SOFT_KEYBOARD_SENTINEL);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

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
    onBlur: () => setKeyboardOpen(false),
    onInput: (e: FormEvent<HTMLTextAreaElement>) => {
      const f = e.currentTarget;
      if (enabledRef.current) {
        for (const k of typedKeys(prev.current, f.value)) {
          sendRef.current({ type: 'key_down', key: k.key, code: k.code });
          sendRef.current({ type: 'key_up', key: k.key, code: k.code });
        }
      }
      const next = rearmSoftKeyboard(f.value);
      if (next !== f.value) f.value = next;
      prev.current = next;
    },
  };

  return { touchHandlers, keyboardField, keyboardOpen, toggleKeyboard };
}
