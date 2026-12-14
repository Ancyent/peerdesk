import { useEffect, useRef, type KeyboardEvent } from 'react';
import { KeyGate, isPasteShortcut } from '../clipboard/keyGate';
import { RemoteKeys, isMac, type KeyRules } from './remoteKeys';
import type { KeyEventOut } from './stickyKeys';

interface Options {
  /** Nothing typed here goes anywhere while false. */
  enabled: boolean;
  send: (event: KeyEventOut) => void;
  toMac: boolean;
  cmdAsCtrl: boolean;
  /** Clipboard sync: a paste waits for it, so that what was copied here is
   *  there before the keystroke that pastes it. */
  beforePaste?: () => Promise<unknown>;
}

/** The keyboard for the element that shows the remote screen. */
export function useRemoteKeys(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const keys = useRef<RemoteKeys>(null);
  keys.current ??= new RemoteKeys();
  const gate = useRef<KeyGate>(null);
  gate.current ??= new KeyGate();

  const handlers = useRef({
    onKeyDown(e: KeyboardEvent) {
      const { enabled, beforePaste } = latest.current;
      if (!enabled) return;
      const out = keys.current!.press(e, rules());
      if (!out) return;
      e.preventDefault();
      if (beforePaste && isPasteShortcut(e)) gate.current!.hold(beforePaste(), () => say(out));
      else gate.current!.run(() => say(out));
    },
    onKeyUp(e: KeyboardEvent) {
      if (!latest.current.enabled) return;
      e.preventDefault();
      const out = keys.current!.release(e, rules());
      gate.current!.run(() => say(out));
    },
    /** Whatever is let go from here on is not heard. */
    onBlur() {
      const out = keys.current!.releaseAll();
      if (latest.current.enabled) gate.current!.run(() => say(out));
    },
  });
  const rules = (): KeyRules => ({ fromMac: isMac, toMac: latest.current.toMac, cmdAsCtrl: latest.current.cmdAsCtrl });
  const say = (out: KeyEventOut[]) => { for (const e of out) latest.current.send(e); };

  // WebKit does not tell React when the whole window loses the keyboard.
  useEffect(() => {
    const { onBlur } = handlers.current;
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);
  // The machine let go of them by itself, or was told to stop listening.
  useEffect(() => { if (!options.enabled) keys.current!.releaseAll(); }, [options.enabled]);

  return handlers.current;
}
