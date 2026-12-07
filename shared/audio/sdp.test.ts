import { describe, it, expect } from 'vitest';
import { preferStereoOpus } from './sdp';

const OFFER = [
  'v=0',
  'm=video 9 UDP/TLS/RTP/SAVPF 96',
  'a=rtpmap:96 VP8/90000',
  'a=fmtp:96 x-google-start-bitrate=1000',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63',
  'a=recvonly',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:63 red/48000/2',
  'a=fmtp:63 111/111',
  '',
].join('\r\n');

describe('preferStereoOpus', () => {
  it('asks for stereo on the Opus payload type only', () => {
    const out = preferStereoOpus(OFFER);
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1\r\n');
    expect(out).toContain('a=fmtp:96 x-google-start-bitrate=1000\r\n');
    expect(out).toContain('a=fmtp:63 111/111\r\n');
  });

  it('changes nothing else', () => {
    const out = preferStereoOpus(OFFER);
    expect(out.replace(';stereo=1', '')).toBe(OFFER);
  });

  it('is idempotent and respects an explicit choice', () => {
    const once = preferStereoOpus(OFFER);
    expect(preferStereoOpus(once)).toBe(once);
    const mono = OFFER.replace('useinbandfec=1', 'useinbandfec=1;stereo=0');
    expect(preferStereoOpus(mono)).toBe(mono);
  });

  it('leaves an SDP without Opus alone', () => {
    const noAudio = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\n';
    expect(preferStereoOpus(noAudio)).toBe(noAudio);
  });

  it('keeps bare newlines when the SDP uses them', () => {
    const lf = OFFER.split('\r\n').join('\n');
    const out = preferStereoOpus(lf);
    expect(out).not.toContain('\r');
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1\n');
  });
});
