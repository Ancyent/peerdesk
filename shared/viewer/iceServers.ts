/** What `GET /turn/credentials` answers. */
export interface TurnCredentials { urls: string[]; username: string; credential: string }

/** The same as a connection takes them: only the relay needs signing in to. */
export function toIceServers({ urls, username, credential }: TurnCredentials): RTCIceServer[] {
  const stun = urls.filter(u => u.startsWith('stun:'));
  const turn = urls.filter(u => u.startsWith('turn:'));
  return [
    ...(stun.length ? [{ urls: stun }] : []),
    ...(turn.length ? [{ urls: turn, username, credential }] : []),
  ];
}
