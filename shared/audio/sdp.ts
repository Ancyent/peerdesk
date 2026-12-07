// SDP adjustments for the session's audio track.

/**
 * Asks the host for stereo Opus. The `stereo=1` fmtp parameter is how a
 * receiver says it wants stereo (RFC 7587); without it Chromium decodes the
 * host's stereo stream as mono. Every Opus payload type in the SDP gets it,
 * once; an SDP without Opus comes back unchanged.
 */
export function preferStereoOpus(sdp: string): string {
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(eol);
  const opus = new Set<string>();
  for (const line of lines) {
    const m = /^a=rtpmap:(\d+) opus\/48000\/2$/i.exec(line);
    if (m) opus.add(m[1]);
  }
  if (opus.size === 0) return sdp;
  return lines
    .map((line) => {
      const m = /^a=fmtp:(\d+) (.*)$/.exec(line);
      if (!m || !opus.has(m[1])) return line;
      const params = m[2].split(';').map((p) => p.trim()).filter(Boolean);
      if (params.some((p) => p.toLowerCase().startsWith('stereo='))) return line;
      return `a=fmtp:${m[1]} ${[...params, 'stereo=1'].join(';')}`;
    })
    .join(eol);
}
