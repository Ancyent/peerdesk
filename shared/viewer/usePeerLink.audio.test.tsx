// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { usePeerLink, type PeerMessage } from './usePeerLink';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  createDataChannel() { return { readyState: 'connecting', addEventListener() {}, removeEventListener() {} }; }
  async createOffer(opts: unknown) { this.offerOptions = opts; return { type: 'offer', sdp: OFFER_SDP }; }
  async setLocalDescription(d: { type: string; sdp: string }) {
    if (FakePC.refuseEditedSdp && d.sdp !== OFFER_SDP) throw new Error('InvalidModificationError');
    this.localDescription = d;
  }
  addEventListener() {}
  removeEventListener() {}
  close() {}
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let rtc: ReturnType<typeof usePeerLink>;
let sent: PeerMessage[];

function mount() {
  sent = [];
  function Harness() {
    rtc = usePeerLink({ send: (m) => { sent.push(m); }, iceServers: async () => [], onLink: () => {} });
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

const offerSent = () => sent.find((m): m is Extract<PeerMessage, { type: 'offer' }> => m.type === 'offer');

describe('usePeerLink audio', () => {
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
