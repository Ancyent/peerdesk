/** How the picture may arrive. The machine picks from what the offer lists, so
 *  a format this side should not get is left out of it. */
export const VIDEO_FORMATS = ['auto', 'h264'] as const;
export type VideoFormat = (typeof VIDEO_FORMATS)[number];

/** Anything else, such as a format an older app could save, means automatic. */
export const toVideoFormat = (v: string | null | undefined): VideoFormat => (v === 'h264' ? 'h264' : 'auto');

/** Where the web client keeps it: what plays well depends on the browser. */
export const VIDEO_FORMAT_KEY = 'pd-video-format';

/** The answer must not hold up the connection. */
const ASK_MS = 1_000;

/** Whether this device says it cannot play AV1 at the pace of a session: an
 *  older phone, say, can play it and stutters. No answer counts as able. */
export async function av1TooSlow(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const asked = navigator.mediaCapabilities.decodingInfo({
      type: 'webrtc',
      video: { contentType: 'video/AV1', width: 1920, height: 1080, bitrate: 4_000_000, framerate: 30 },
    } as unknown as MediaDecodingConfiguration);
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ASK_MS); });
    const info = await Promise.race([asked, late]);
    return info !== null && info.supported && !info.smooth;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The offer without AV1, and without what repeats its lost packets. Only for
 *  the copy that is sent: an answer may name fewer formats than were offered. */
export function withoutAv1(sdp: string): string {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(eol);
  const gone = new Set<string>();
  for (const line of lines) {
    const m = /^a=rtpmap:(\d+) AV1\//i.exec(line);
    if (m) gone.add(m[1]);
  }
  for (const line of lines) {
    const m = /^a=fmtp:(\d+) apt=(\d+)/.exec(line);
    if (m && gone.has(m[2])) gone.add(m[1]);
  }
  if (gone.size === 0) return sdp;
  return lines
    .filter((line) => {
      const m = /^a=(?:rtpmap|fmtp|rtcp-fb):(\d+) /.exec(line);
      return !m || !gone.has(m[1]);
    })
    .map((line) => {
      if (!line.startsWith('m=video ')) return line;
      const [media, port, proto, ...formats] = line.split(' ');
      return [media, port, proto, ...formats.filter((f) => !gone.has(f))].join(' ');
    })
    .join(eol);
}
