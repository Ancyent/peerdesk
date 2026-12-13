export interface LiveStats {
  fps: number | null;
  bitrateKbps: number | null;
  rttMs: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  lossPct: number | null;
  /** Whether the picture comes straight from the machine or through the relay. */
  route: 'direct' | 'relay' | null;
}

function routeOf(reports: Map<string, any>, pair: any): LiveStats['route'] {
  const types = [pair?.localCandidateId, pair?.remoteCandidateId]
    .map(id => reports.get(id)?.candidateType).filter(Boolean);
  if (types.length === 0) return null;
  return types.includes('relay') ? 'relay' : 'direct';
}

export function parseStats(cur: RTCStatsReport, prev?: RTCStatsReport): LiveStats | null {
  let inbound: any = null;
  let codecMime: string | null = null;
  let rttMs: number | null = null;
  let pair: any = null;
  const curMap = cur as unknown as Map<string, any>;
  curMap.forEach((r) => {
    if (r.type === 'inbound-rtp' && r.kind === 'video') inbound = r;
    // Several pairs can have worked, and more than one be nominated.
    if (r.type === 'candidate-pair' && r.state === 'succeeded' && (r.nominated || !pair)) pair = r;
  });
  // Where the browser names the pair in use, that one counts.
  curMap.forEach((r) => {
    if (r.type === 'transport' && r.selectedCandidatePairId) pair = curMap.get(r.selectedCandidatePairId) ?? pair;
  });
  if (pair?.currentRoundTripTime != null) rttMs = Math.round(pair.currentRoundTripTime * 1000);
  if (!inbound) return null;
  if (inbound.codecId) {
    const c = curMap.get(inbound.codecId);
    if (c?.mimeType) codecMime = String(c.mimeType).replace('video/', '');
  }
  let bitrateKbps: number | null = null;
  const prevMap = prev as unknown as Map<string, any> | undefined;
  const p = prevMap?.get(inbound.id);
  if (p && inbound.bytesReceived != null && p.bytesReceived != null && inbound.timestamp > p.timestamp) {
    const bits = (inbound.bytesReceived - p.bytesReceived) * 8;
    const secs = (inbound.timestamp - p.timestamp) / 1000;
    bitrateKbps = Math.round(bits / secs / 1000);
  }
  const recv = inbound.packetsReceived ?? 0;
  const lost = inbound.packetsLost ?? 0;
  const lossPct = recv + lost > 0 ? (lost / (recv + lost)) * 100 : null;
  return {
    fps: inbound.framesPerSecond ?? null,
    bitrateKbps,
    rttMs,
    width: inbound.frameWidth ?? null,
    height: inbound.frameHeight ?? null,
    codec: codecMime,
    lossPct,
    route: routeOf(curMap, pair),
  };
}
