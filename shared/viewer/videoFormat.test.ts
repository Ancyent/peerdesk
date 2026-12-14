import { afterEach, describe, expect, it, vi } from 'vitest';
import { av1TooSlow, toVideoFormat, withoutAv1 } from './videoFormat';

const SDP = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'a=rtpmap:111 opus/48000/2',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 97 45 46 103',
  'a=rtpmap:96 VP8/90000',
  'a=rtpmap:97 rtx/90000',
  'a=fmtp:97 apt=96',
  'a=rtpmap:45 AV1/90000',
  'a=rtcp-fb:45 nack pli',
  'a=fmtp:45 level-idx=5;profile=0;tier=0',
  'a=rtpmap:46 rtx/90000',
  'a=fmtp:46 apt=45',
  'a=rtpmap:103 H264/90000',
  '',
].join('\r\n');

describe('the offer without AV1', () => {
  it('loses AV1 and its repeats, and nothing else', () => {
    expect(withoutAv1(SDP).split('\r\n')).toEqual([
      'v=0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=rtpmap:111 opus/48000/2',
      'm=video 9 UDP/TLS/RTP/SAVPF 96 97 103',
      'a=rtpmap:96 VP8/90000',
      'a=rtpmap:97 rtx/90000',
      'a=fmtp:97 apt=96',
      'a=rtpmap:103 H264/90000',
      '',
    ]);
  });

  it('is the same offer when there was none', () => {
    const without = withoutAv1(SDP);
    expect(withoutAv1(without)).toBe(without);
  });
});

it('takes what an older app could save as automatic', () => {
  expect([null, '', 'auto', 'vp9', 'av1', 'h264'].map(toVideoFormat)).toEqual(['auto', 'auto', 'auto', 'auto', 'auto', 'h264']);
});

describe('whether AV1 is too slow here', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  const engine = (decodingInfo: () => Promise<unknown>) => vi.stubGlobal('navigator', { mediaCapabilities: { decodingInfo } });

  it('goes by what the engine says', async () => {
    engine(async () => ({ supported: true, smooth: false }));
    expect(await av1TooSlow()).toBe(true);
    engine(async () => ({ supported: true, smooth: true }));
    expect(await av1TooSlow()).toBe(false);
  });

  it('does not hold it against an engine that cannot say, or does not answer', async () => {
    vi.stubGlobal('navigator', {});
    expect(await av1TooSlow()).toBe(false);
    engine(async () => { throw new TypeError('webrtc'); });
    expect(await av1TooSlow()).toBe(false);
    vi.useFakeTimers();
    engine(() => new Promise(() => {}));
    const asked = av1TooSlow();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await asked).toBe(false);
  });
});
