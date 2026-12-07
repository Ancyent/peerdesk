// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useWebRTC } from './useWebRTC';
import type { SignalingMessage } from '../types/messages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@pd/auth', () => ({ getTokens: () => null }));
vi.mock('../api/client', () => ({ api: {} }));

const OFFER_SDP = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=recvonly',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  '',
].join('\r\n');

// Just enough of RTCPeerConnection for the hook's offer and track handling.
class FakePC {
  static last: FakePC | null = null;
  static refuseEditedSdp = false;
  ontrack: ((e: { track: { kind: string }; streams: unknown[] }) => void) | null = null;
  onicecandidate: unknown = null;
  localDescription: { type: string; sdp: string } | null = null;
  offerOptions: unknown = null;
  constructor() { FakePC.last = this; }
  createDataChannel() { return { readyState: 'connecting', addEventListener() {} }; }
  async createOffer(opts: unknown) { this.offerOptions = opts; return { type: 'offer', sdp: OFFER_SDP }; }
  async setLocalDescription(d: { type: string; sdp: string }) {
    if (FakePC.refuseEditedSdp && d.sdp !== OFFER_SDP) throw new Error('InvalidModificationError');
    this.localDescription = d;
  }
  close() {}
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let rtc: ReturnType<typeof useWebRTC>;
let sent: SignalingMessage[];

function mount() {
  sent = [];
  function Harness() {
    rtc = useWebRTC((m) => { sent.push(m); });
    return null;
  }
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<Harness />); });
}

const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });

beforeEach(() => {
  FakePC.last = null;
  FakePC.refuseEditedSdp = false;
  vi.stubGlobal('RTCPeerConnection', FakePC);
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

const offerSent = () => sent.find((m): m is Extract<SignalingMessage, { type: 'offer' }> => m.type === 'offer');

describe('useWebRTC audio', () => {
  it('asks the host for audio, in stereo', async () => {
    mount();
    await act(async () => { await rtc.startOffer(); });
    await flush();
    expect(FakePC.last!.offerOptions).toMatchObject({ offerToReceiveVideo: true, offerToReceiveAudio: true });
    expect(offerSent()!.sdp).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1');
  });

  it('still connects when the browser refuses the stereo edit', async () => {
    FakePC.refuseEditedSdp = true;
    mount();
    await act(async () => { await rtc.startOffer(); });
    await flush();
    expect(offerSent()!.sdp).toBe(OFFER_SDP);
  });

  it('keeps the audio track apart from the video stream', async () => {
    mount();
    await act(async () => { await rtc.startOffer(); });
    const audioStream = { id: 'peerdesk-audio' };
    const videoStream = { id: 'peerdesk' };
    act(() => { FakePC.last!.ontrack!({ track: { kind: 'audio' }, streams: [audioStream] }); });
    expect(rtc.audioStream).toBe(audioStream);
    expect(rtc.stream).toBeNull();
    act(() => { FakePC.last!.ontrack!({ track: { kind: 'video' }, streams: [videoStream] }); });
    expect(rtc.stream).toBe(videoStream);
    expect(rtc.audioStream).toBe(audioStream);
    act(() => { rtc.disconnect(); });
    expect(rtc.audioStream).toBeNull();
    expect(rtc.stream).toBeNull();
  });
});
