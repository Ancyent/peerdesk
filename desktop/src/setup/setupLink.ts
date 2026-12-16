/** A `peerdesk://setup` link opened from a browser: the setup page of a
 *  server hands one to the app so nobody types a server or a key. */

export interface SetupLink {
  /** The server, as `apply_config_link` keeps it. */
  server: string;
  /** What is applied: only the server and the one-time token. */
  link: string;
}

/** The one-time tokens the setup page gives out. */
const TOKEN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

/** A link a browser may hand over, or null. A web page can open any link,
 *  so a clicked one may only join a server with a token that works once:
 *  never set a password or a lasting key. Those links still work pasted in
 *  Settings › Account, where the person put them on purpose. */
export function readSetupLink(url: string): SetupLink | null {
  const query = url.trim().match(/^peerdesk:\/\/setup\/?\?(.*)$/)?.[1];
  if (query === undefined) return null;
  const params = new URLSearchParams(query);
  if (params.has('password') || params.has('api_key')) return null;
  const server = params.get('server') ?? '';
  const token = (params.get('api_token') ?? '').toUpperCase();
  if (!TOKEN.test(token)) return null;
  let parsed: URL;
  try { parsed = new URL(server); } catch { return null; }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username || parsed.password) return null;
  const origin = parsed.origin;
  return { server: origin, link: `peerdesk://setup?server=${encodeURIComponent(origin)}&api_token=${token}` };
}
