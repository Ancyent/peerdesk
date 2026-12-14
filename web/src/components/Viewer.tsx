import { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import { RemotePointer, normToPx, useLastPicture, useRemoteKeys, useWheel } from '@pd/viewer';

interface Props {
  stream: MediaStream | null;
  connected: boolean;
  isViewOnly?: boolean;
  onMouseMove: (x: number, y: number) => void;
  onMouseDown: (button: number) => void;
  onMouseUp: (button: number) => void;
  onKeyDown: (key: string, code: string) => void;
  onKeyUp: (key: string, code: string) => void;
  /** The machine is a Mac, or else whether a Mac's Command is its Ctrl. */
  toMac?: boolean;
  cmdAsCtrl?: boolean;
  onScroll: (dx: number, dy: number) => void;
  cursor?: { x: number; y: number } | null;
  /** This computer's pointer does not move the remote one. */
  ownPointer?: boolean;
  /** It went off the picture. */
  onMouseAway?: () => void;
  /** Clipboard sync: run before a paste shortcut is forwarded, so the local
   *  clipboard reaches the host before the keystroke that pastes it. */
  onBeforePaste?: () => Promise<void>;
  /** Clipboard sync: a click or key in the remote view is a user gesture,
   *  which is what a browser wants before it lets us write the clipboard. */
  onUserGesture?: () => void;
}

export interface ViewerHandle {
  videoElement: HTMLVideoElement | null;
  /** Sends the keyboard to the remote screen. */
  focus: () => void;
  /** Keeps the picture that is there now; see useLastPicture. */
  holdPicture: () => void;
}

export const Viewer = forwardRef<ViewerHandle, Props>(function Viewer(
  { stream, connected, isViewOnly = false, onMouseMove, onMouseDown, onMouseUp, onKeyDown, onKeyUp, toMac = false, cmdAsCtrl = true, onScroll, cursor, ownPointer = false, onMouseAway, onBeforePaste, onUserGesture },
  ref
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const keys = useRemoteKeys({
    enabled: !isViewOnly, toMac, cmdAsCtrl, beforePaste: onBeforePaste,
    send: ({ type, key, code }) => (type === 'key_down' ? onKeyDown : onKeyUp)(key, code),
  });
  useWheel(() => surfaceRef.current, !isViewOnly, onScroll);
  const last = useLastPicture(() => videoRef.current, connected);

  useImperativeHandle(ref, () => ({
    get videoElement() { return videoRef.current; },
    focus: () => surfaceRef.current?.focus(),
    holdPicture: last.hold,
  }));

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    video.srcObject = stream;
    // Autoplay rejection is normal browser behavior (e.g. no prior user
    // gesture) and the viewer already shows the video element either way;
    // nothing actionable for the user to do here.
    video.play().catch(console.error);
    const sync = setInterval(() => {
      if (video.buffered.length > 0) {
        const live = video.buffered.end(video.buffered.length - 1);
        if (live - video.currentTime > 0.5) video.currentTime = live - 0.1;
      }
    }, 1000);
    return () => clearInterval(sync);
  }, [stream]);

  const relPos = (e: React.MouseEvent) => {
    const video = videoRef.current;
    const vw = video?.videoWidth ?? 0, vh = video?.videoHeight ?? 0;
    if (!vw || !vh) return { x: 0, y: 0, inBounds: false };
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const ca = rect.width / rect.height, va = vw / vh;
    let rW: number, rH: number, oX: number, oY: number;
    if (ca > va) { rH = rect.height; rW = rH * va; oX = (rect.width - rW) / 2; oY = 0; }
    else          { rW = rect.width; rH = rW / va;  oX = 0; oY = (rect.height - rH) / 2; }
    const lX = e.clientX - rect.left - oX, lY = e.clientY - rect.top - oY;
    return { x: lX / rW, y: lY / rH, inBounds: lX >= 0 && lY >= 0 && lX <= rW && lY <= rH };
  };

  return (
    <div style={{ width: '100%', height: '100%', background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div ref={wrapRef} style={{ position: 'relative', width: '100%', height: '100%' }}>
        <video ref={videoRef} autoPlay muted playsInline style={{ width: '100%', height: '100%', display: 'block', objectFit: 'contain', background: '#000' }} />
        {last.picture}
        {/* This computer's pointer hides only when the remote one is drawn
            in its place. */}
        <div ref={surfaceRef} tabIndex={0} style={{ position: 'absolute', inset: 0, outline: 'none', cursor: isViewOnly || ownPointer || !cursor ? 'default' : 'none' }}
          onMouseMove={e => { if (isViewOnly) return; const p = relPos(e); if (p.inBounds) onMouseMove(p.x, p.y); else onMouseAway?.(); }}
          onMouseLeave={() => { if (!isViewOnly) onMouseAway?.(); }}
          onMouseDown={e => { onUserGesture?.(); if (isViewOnly) return; e.preventDefault(); e.currentTarget.focus(); const p = relPos(e); if (p.inBounds) onMouseDown(e.button); }}
          // Letting go counts wherever it happens, or the button stays held there.
          onPointerDown={e => { if (e.pointerType === 'mouse') e.currentTarget.setPointerCapture?.(e.pointerId); }}
          onMouseUp={e => { if (isViewOnly) return; e.preventDefault(); onMouseUp(e.button); }}
          {...keys}
          onKeyDown={e => { onUserGesture?.(); keys.onKeyDown(e); }}
          onMouseEnter={e => { if (!isViewOnly) (e.currentTarget as HTMLDivElement).focus(); }}
          onContextMenu={e => e.preventDefault()}
        />
        {(() => {
          if (!cursor || !wrapRef.current || !videoRef.current) return null;
          const r = wrapRef.current.getBoundingClientRect();
          const p = normToPx(cursor.x, cursor.y, { width: r.width, height: r.height },
            videoRef.current.videoWidth, videoRef.current.videoHeight);
          if (!p) return null;
          return <RemotePointer left={p.left} top={p.top} theirs={ownPointer && !isViewOnly} />;
        })()}
      </div>
    </div>
  );
});
