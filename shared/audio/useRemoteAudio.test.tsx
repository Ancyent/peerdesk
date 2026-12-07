// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useRemoteAudio, type RemoteAudio } from './useRemoteAudio';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A browser's autoplay policy, reduced to the one rule that matters here:
// audible playback needs a prior user gesture; muted playback never does.
let gestureSeen = false;
let playCalls: Array<{ muted: boolean }> = [];

beforeEach(() => {
  gestureSeen = false;
  playCalls = [];
  vi.spyOn(window.HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    playCalls.push({ muted: this.muted });
    if (!this.muted && !gestureSeen) {
      return Promise.reject(Object.assign(new Error('play() needs a user gesture'), { name: 'NotAllowedError' }));
    }
    return Promise.resolve();
  });
  vi.spyOn(window.HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let audio: RemoteAudio;

function Harness({ enabled, stream }: { enabled: boolean; stream: MediaStream | null }) {
  audio = useRemoteAudio({ enabled, stream });
  return <audio ref={audio.ref} />;
}

// happy-dom's own MediaStream: its srcObject setter checks the type.
const streamA = new window.MediaStream();
const streamB = new window.MediaStream();

function mount(enabled: boolean, stream: MediaStream | null) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<Harness enabled={enabled} stream={stream} />); });
  return (e: boolean, s: MediaStream | null) => act(() => { root!.render(<Harness enabled={e} stream={s} />); });
}

const element = () => container!.querySelector('audio')! as HTMLAudioElement & { srcObject: unknown };
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
});

describe('useRemoteAudio', () => {
  it('plays with sound when the browser allows it', async () => {
    gestureSeen = true; // e.g. the user clicked Connect on this page
    mount(true, streamA);
    await flush();
    expect(element().srcObject).toBe(streamA);
    expect(element().muted).toBe(false);
    expect(audio.muted).toBe(false);
    expect(audio.blocked).toBe(false);
  });

  it('shows muted and keeps playing silently when autoplay with sound is refused', async () => {
    mount(true, streamA);
    await flush();
    expect(audio.blocked).toBe(true);
    expect(audio.muted).toBe(true);
    expect(element().muted).toBe(true);
    // It tried audible first, then fell back to muted playback.
    expect(playCalls).toEqual([{ muted: false }, { muted: true }]);
  });

  it('starts the sound on the first click anywhere on the page', async () => {
    mount(true, streamA);
    await flush();
    expect(audio.blocked).toBe(true);
    gestureSeen = true;
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    await flush();
    expect(audio.blocked).toBe(false);
    expect(audio.muted).toBe(false);
    expect(element().muted).toBe(false);
  });

  it('starts the sound on the first key press too', async () => {
    mount(true, streamA);
    await flush();
    gestureSeen = true;
    act(() => { window.dispatchEvent(new Event('keydown')); });
    await flush();
    expect(audio.muted).toBe(false);
  });

  it('the mute control unmutes a held sound (the click is the gesture)', async () => {
    mount(true, streamA);
    await flush();
    gestureSeen = true;
    act(() => { audio.toggle(); });
    await flush();
    expect(audio.muted).toBe(false);
    expect(element().muted).toBe(false);
  });

  it('the mute control mutes and unmutes', async () => {
    gestureSeen = true;
    mount(true, streamA);
    await flush();
    act(() => { audio.toggle(); });
    expect(audio.muted).toBe(true);
    expect(element().muted).toBe(true);
    act(() => { audio.toggle(); });
    await flush();
    expect(audio.muted).toBe(false);
    expect(element().muted).toBe(false);
  });

  it('a muted viewer stays muted across a reconnect', async () => {
    gestureSeen = true;
    const rerender = mount(true, streamA);
    await flush();
    act(() => { audio.toggle(); });
    rerender(true, streamB);
    await flush();
    expect(element().srcObject).toBe(streamB);
    expect(element().muted).toBe(true);
    expect(audio.muted).toBe(true);
  });

  it('a user who muted is not unmuted by a page click', async () => {
    mount(true, streamA);
    await flush();
    expect(audio.blocked).toBe(true);
    gestureSeen = true;
    act(() => { audio.toggle(); }); // held, so this click unmutes...
    await flush();
    expect(audio.muted).toBe(false);
    act(() => { audio.toggle(); }); // ...and this one mutes again
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    await flush();
    expect(audio.muted).toBe(true);
    expect(element().muted).toBe(true);
  });

  it('plays nothing when the host announced no audio', async () => {
    gestureSeen = true;
    mount(false, streamA);
    await flush();
    expect(element().srcObject).toBeNull();
    expect(playCalls).toEqual([]);
    expect(audio.blocked).toBe(false);
  });

  it('detaches the stream when the session ends', async () => {
    gestureSeen = true;
    const rerender = mount(true, streamA);
    await flush();
    rerender(true, null);
    await flush();
    expect(element().srcObject).toBeNull();
  });
});
