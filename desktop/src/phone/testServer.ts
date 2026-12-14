/** A PeerDesk server for the phone's tests, at desk.example.com. */
export const sentTo: string[] = [];
export const sendsTo = (url: string) => sentTo.filter(u => u === url).length;

const token = `h.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 9000, account_id: 'a1' }))}.s`;
const machine = (peer_id: string, name: string) => ({
  id: `m${peer_id}`, peer_id, name, os: 'Windows 11', is_online: true, last_seen_at: null, company_id: null, location_id: null,
  approval_status: 'approved', agent_version: '0.6.19', uninstalled_at: null,
});
const ANSWERS: Record<string, unknown> = {
  '/health': { status: 'ok' },
  '/auth/login': { access_token: token, refresh_token: 'r' },
  '/users/me': { id: 'u1', email: 'ana@example.com', name: 'Ana' },
  '/releases/latest': { version: '0.7.0', assets: [{ name: 'PeerDesk.msi' }, { name: 'peerdesk-android-0.7.0.apk', browser_download_url: '/api/releases/download/peerdesk-android-0.7.0.apk' }] },
  '/machines': [machine('987654321', 'Reception PC'), machine('630118942', 'Warehouse scanner')],
};

export async function server(input: RequestInfo | URL): Promise<Response> {
  const url = String(input);
  sentTo.push(url);
  if (!url.startsWith('https://desk.example.com/api')) throw new TypeError('no such host');
  const path = url.slice('https://desk.example.com/api'.length).split('?')[0];
  return path in ANSWERS ? new Response(JSON.stringify(ANSWERS[path])) : new Response('{}', { status: 404 });
}
