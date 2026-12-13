// Plays the host's audio track in a viewer session, shared by the web and
// desktop viewers so both behave the same.
//
// The host only sends audio when it permits it (`capabilities.audio`), and
// the viewer only shows its mute control then. Sound starts on its own when
// the browser allows it. Browsers refuse to start audible playback on a page
// the user has not interacted with yet (autoplay policy): then the control
// shows "muted", and the first click or key press anywhere on the page, or
// the control itself, starts the sound.
import { useCallback, useEffect, useRef, useState } from 'react';

export interface RemoteAudioOptions {
  /** The host announced audio for this session. */
  enabled: boolean;
  /** The session's audio track, once it has arrived. */
  stream: MediaStream | null;
  /** Wait for the user to turn the sound on. */
  startMuted?: boolean;
}

export interface RemoteAudio {
  /** Attach to the session's (hidden) <audio> element. */
  ref: (el: HTMLAudioElement | null) => void;
  /** No sound is playing: the user muted it, or the browser is holding it. */
  muted: boolean;
  /** The browser is holding the sound until the user interacts with the page. */
  blocked: boolean;
  /** From the mute control (a user gesture): mute, or unmute and start. */
  toggle(): void;
}

/** True when play() was refused for want of a user gesture. */
function isAutoplayRefusal(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: unknown }).name === 'NotAllowedError';
}

export function useRemoteAudio({ enabled, stream, startMuted = false }: RemoteAudioOptions): RemoteAudio {
  const [el, setEl] = useState<HTMLAudioElement | null>(null);
  // The user's choice, kept for the whole viewer: a reconnect does not unmute
  // what the user muted.
  const [wantSound, setWantSound] = useState(!startMuted);
  const [blocked, setBlocked] = useState(false);
  const wantRef = useRef(wantSound);
  wantRef.current = wantSound;

  const ref = useCallback((node: HTMLAudioElement | null) => setEl(node), []);

  // Starts audible playback. Resolves to whether the browser allowed it.
  const startAudible = useCallback(async (audio: HTMLAudioElement): Promise<boolean> => {
    audio.muted = false;
    try {
      await audio.play();
      setBlocked(false);
      return true;
    } catch (e) {
      if (isAutoplayRefusal(e)) {
        // Held until a gesture. Muted playback is still allowed, so keep the
        // element running and in sync; only the sound waits.
        audio.muted = true;
        setBlocked(true);
        audio.play().catch(() => {});
      }
      return false;
    }
  }, []);

  // Attach the stream while the session has audio; detach otherwise.
  useEffect(() => {
    if (!el) return;
    if (!enabled || !stream) {
      el.pause?.();
      el.srcObject = null;
      setBlocked(false);
      return;
    }
    el.srcObject = stream;
    if (wantRef.current) {
      void startAudible(el);
    } else {
      el.muted = true;
      el.play().catch(() => {});
    }
    return () => {
      el.pause?.();
      el.srcObject = null;
    };
  }, [el, enabled, stream, startAudible]);

  // While the browser holds the sound, the first click or key anywhere on the
  // page is the gesture it waits for.
  useEffect(() => {
    if (!blocked || !el || !wantSound) return;
    const unlock = () => { void startAudible(el); };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    return () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, [blocked, el, wantSound, startAudible]);

  const toggle = useCallback(() => {
    const audible = wantRef.current && !blocked;
    if (audible) {
      setWantSound(false);
      if (el) el.muted = true;
      return;
    }
    setWantSound(true);
    if (el && enabled && stream) void startAudible(el);
    else setBlocked(false);
  }, [blocked, el, enabled, stream, startAudible]);

  return { ref, muted: !wantSound || blocked, blocked: wantSound && blocked, toggle };
}
