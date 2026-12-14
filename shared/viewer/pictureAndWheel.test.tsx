// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useLastPicture } from './useLastPicture';
import { useWheel } from './useWheel';
import { toIceServers } from './iceServers';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLDivElement;
beforeEach(() => { vi.useFakeTimers(); box = document.createElement('div'); document.body.append(box); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); box.remove(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('useLastPicture', () => {
  let hold: () => void;
  let frame: (() => void) | undefined;
  const drawImage = vi.fn();
  function Probe({ connected }: { connected: boolean }) {
    const video = useRef<HTMLVideoElement>(null);
    const last = useLastPicture(() => video.current, connected);
    hold = last.hold;
    return <><video ref={video} />{last.picture}</>;
  }
  const shown = () => box.querySelector('canvas')!.style.display !== 'none';
  const render = (connected: boolean) => act(() => root.render(<Probe connected={connected} />));
  beforeEach(() => {
    drawImage.mockReset();
    frame = undefined;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
    render(true);
    const video = box.querySelector('video')!;
    Object.defineProperty(video, 'videoWidth', { value: 1920, configurable: true });
    Object.defineProperty(video, 'videoHeight', { value: 1080, configurable: true });
    Object.assign(video, { requestVideoFrameCallback: (cb: () => void) => { frame = cb; return 1; }, cancelVideoFrameCallback: () => { frame = undefined; } });
  });

  it('lies over the video from the loss until a new picture', () => {
    expect(shown()).toBe(false);
    act(() => hold());
    render(false);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(shown()).toBe(true);
    expect(box.querySelector('canvas')!.width).toBe(1920);
    render(true);
    expect(shown()).toBe(true);
    act(() => frame!());
    expect(shown()).toBe(false);
  });

  it('is not drawn over by the black of a second loss', () => {
    act(() => hold());
    render(false);
    act(() => hold());
    expect(drawImage).toHaveBeenCalledTimes(1);
  });

  it('goes away by itself where the webview cannot tell of a new picture', () => {
    Object.assign(box.querySelector('video')!, { requestVideoFrameCallback: undefined });
    act(() => hold());
    render(false);
    render(true);
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(shown()).toBe(false);
  });
});

describe('useWheel', () => {
  const onScroll = vi.fn();
  function Probe({ active }: { active: boolean }) {
    const el = useRef<HTMLDivElement>(null);
    useWheel(() => el.current, active, onScroll);
    return <div ref={el} data-pad />;
  }
  const turn = () => {
    const e = new WheelEvent('wheel', { deltaY: 160, bubbles: true, cancelable: true });
    box.querySelector('[data-pad]')!.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it('keeps the wheel from this app and sends it there, only while it may', () => {
    onScroll.mockReset();
    act(() => root.render(<Probe active />));
    expect(turn()).toBe(true);
    expect(onScroll).toHaveBeenCalledWith(0, 2);
    act(() => root.render(<Probe active={false} />));
    expect(turn()).toBe(false);
    expect(onScroll).toHaveBeenCalledTimes(1);
  });
});

describe('toIceServers', () => {
  it('signs in to the relay only', () => {
    expect(toIceServers({ urls: ['turn:r:1?transport=udp', 'stun:r:1', 'turn:r:1?transport=tcp'], username: 'u', credential: 'c' })).toEqual([
      { urls: ['stun:r:1'] },
      { urls: ['turn:r:1?transport=udp', 'turn:r:1?transport=tcp'], username: 'u', credential: 'c' },
    ]);
    expect(toIceServers({ urls: [], username: 'u', credential: 'c' })).toEqual([]);
  });
});
