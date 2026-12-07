import type { SignalingMessage } from '../types/messages';

/** The `join` sent to signaling. Optional fields are left out rather than sent
 *  as undefined/null, so a viewer with nothing to add sends exactly the
 *  message it always did. */
export function buildJoin(
  peerId: string,
  password: string,
  accessToken: string | null | undefined,
  ticket: string | undefined,
): Extract<SignalingMessage, { type: 'join' }> {
  return {
    type: 'join',
    peer_id: peerId,
    password,
    ...(accessToken ? { token: accessToken } : {}),
    ...(ticket ? { ticket } : {}),
  };
}
