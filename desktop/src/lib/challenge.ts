const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');

async function hmac(key: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(text)));
}

/** Proves the password to the server without sending it. Mirrors
 *  `verify_challenge_response` in server/signaling/session.py. */
export async function challengeResponse(nonce: string, password: string): Promise<string> {
  return hmac(await hmac('peerdesk-v1', password), nonce);
}
