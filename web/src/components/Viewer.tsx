import { useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import { normToPx, useLastPicture, useWheel } from '@pd/viewer';
import { KeyGate, isPasteShortcut } from '@pd/clipboard';

interface Props {
  stream: MediaStream | null;
  connected: boolean;
  isViewOnly?: boolean;
  onMouseMove: (x: number, y: number) => void;
  onMouseDown: (button: number) => void;
  onMouseUp: (button: number) => void;
  onKeyDown: (key: string, code: string) => void;
  onKeyUp: (key: string, code: string) => void;
  onScroll: (dx: number, dy: number) => void;
  cursor?: { x: number; y: number } | null;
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
  { stream, connected, isViewOnly = false, onMouseMove, onMouseDown, onMouseUp, onKeyDown, onKeyUp, onScroll, cursor, onBeforePaste, onUserGesture },
  ref
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const keyGate = useRef(new KeyGate()).current;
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
        {/* This computer's pointer hides only when the remote one is drawn. */}
        <div ref={surfaceRef} tabIndex={0} style={{ position: 'absolute', inset: 0, outline: 'none', cursor: isViewOnly || !cursor ? 'default' : 'none' }}
          onMouseMove={e => { if (isViewOnly) return; const p = relPos(e); if (p.inBounds) onMouseMove(p.x, p.y); }}
          onMouseDown={e => { onUserGesture?.(); if (isViewOnly) return; e.preventDefault(); const p = relPos(e); if (p.inBounds) onMouseDown(e.button); }}
          // Letting go counts wherever it happens, or the button stays held there.
          onPointerDown={e => { if (e.pointerType === 'mouse') e.currentTarget.setPointerCapture?.(e.pointerId); }}
          onMouseUp={e => { if (isViewOnly) return; e.preventDefault(); onMouseUp(e.button); }}
          onKeyDown={e => {
            onUserGesture?.();
            if (isViewOnly) return;
            e.preventDefault();
            const { key, code } = e;
            if (onBeforePaste && isPasteShortcut(e)) keyGate.hold(onBeforePaste(), () => onKeyDown(key, code));
            else keyGate.run(() => onKeyDown(key, code));
          }}
          onKeyUp={e => { if (isViewOnly) return; e.preventDefault(); const { key, code } = e; keyGate.run(() => onKeyUp(key, code)); }}
          onMouseEnter={e => { if (!isViewOnly) (e.currentTarget as HTMLDivElement).focus(); }}
          onContextMenu={e => e.preventDefault()}
        />
        {(() => {
          if (!cursor || !wrapRef.current || !videoRef.current) return null;
          const r = wrapRef.current.getBoundingClientRect();
          const p = normToPx(cursor.x, cursor.y, { width: r.width, height: r.height },
            videoRef.current.videoWidth, videoRef.current.videoHeight);
          if (!p) return null;
          return (
            <svg width="20" height="20" viewBox="0 0 24 24" style={{ position: 'absolute',
              left: p.left, top: p.top, pointerEvents: 'none', zIndex: 6,
              filter: 'drop-shadow(0 1px 1px rgba(0,0,0,0.7))' }}>
              <path d="M3 2 L3 20 L8 15 L11 21 L14 20 L11 14 L18 14 Z" fill="#fff" stroke="#000" strokeWidth="1.5" />
            </svg>
          );
        })()}
      </div>
    </div>
  );
});
