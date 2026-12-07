/** Connect tickets (team access Stage 3), shared by every viewer.
 *
 *  Before joining a machine, a viewer asks the API for a short-lived signed
 *  ticket proving that this user, in this account, may reach that peer, and
 *  sends it to signaling with the join. Signaling enforces it only when the
 *  server has REQUIRE_CONNECT_TICKET on, and only for machines enrolled in an
 *  account; a standalone host still needs just its password.
 *
 *  Getting a ticket is therefore best-effort and must never stop a connect:
 *  no session, a 404 (no access, or a standalone peer no account governs), a
 *  server without tickets configured (503), a network failure or a slow API
 *  all mean "join without one". If the server needed one, signaling says so
 *  with a `ticket_required` error, which the viewer explains to the user.
 *
 *  The web and the Tauri app fetch differently (build-time API URL vs. one
 *  read from the agent config), so the fetch is passed in.
 */

/** Long enough for any healthy API, short enough that a hung one does not
 *  hold the connect screen — and well inside both the ticket's 60s lifetime
 *  and the desktop's 60s signaling nonce, which is waiting while this runs. */
export const CONNECT_TICKET_TIMEOUT_MS = 8_000;

export async function obtainConnectTicket(
  accessToken: string | null | undefined,
  peerId: string,
  fetchTicket: (accessToken: string, peerId: string) => Promise<{ ticket: string }>,
  timeoutMs: number = CONNECT_TICKET_TIMEOUT_MS,
): Promise<string | undefined> {
  if (!accessToken || !peerId) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      fetchTicket(accessToken, peerId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('connect ticket timed out')), timeoutMs);
      }),
    ]);
    return typeof res?.ticket === 'string' && res.ticket ? res.ticket : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
