// Maps a signaling error code sent to a viewer onto an i18n key.
//
// Both apps carry these keys under `viewer:errors.*` in their own catalogs.
// The wording may differ per app (the web asks for an ID and a password, the
// desktop only for a password), the key does not.
const WRONG_PASSWORD = 'viewer:errors.wrongPassword';
const NOT_FOUND = 'viewer:errors.machineNotFound';

export function viewerErrorKey(code: string): string {
  switch (code) {
    case 'unauthorized':
    case 'auth_failed':
      return WRONG_PASSWORD;
    case 'not_found':
    case 'agent_not_found':
      return NOT_FOUND;
    case 'hmac_not_configured':
      return 'viewer:errors.hmacNotConfigured';
    case 'nonce_expired_or_not_issued':
      return 'viewer:errors.challengeExpired';
    // Team access: signaling refused the join on the grant, not the password.
    case 'ticket_required':
      return 'viewer:errors.accessRequired';
    case 'ticket_invalid':
      return 'viewer:errors.accessNotConfirmed';
    case 'ticket_check_failed':
      return 'viewer:errors.accessCheckFailed';
    default:
      return 'viewer:errors.generic';
  }
}

export function isWrongPasswordKey(key: string): boolean {
  return key === WRONG_PASSWORD;
}

/** What a refused connection means for the person who asked for it. */
export type FailureKind = 'wrongPassword' | 'notAnswering' | 'declined' | 'noAccess' | 'other';

export interface Failure {
  kind: FailureKind;
  /** Catalog key of the explanation. */
  key: string;
  code?: string;
  /** Asking again may work without anyone changing anything. */
  retryable: boolean;
}

/** The server's words when the host went away between the password and the
 *  request; any other refusal is a person, or the host's own rule, saying no. */
const HOST_GONE = 'Host not connected';

export function failureOf(msg: { type: 'error'; code?: string } | { type: 'denied'; reason?: string }): Failure {
  if (msg.type === 'denied') {
    return msg.reason === HOST_GONE
      ? { kind: 'notAnswering', key: NOT_FOUND, retryable: true }
      : { kind: 'declined', key: 'viewer:errors.connectionDenied', retryable: false };
  }
  const code = String(msg.code ?? '');
  const key = viewerErrorKey(code);
  if (key === WRONG_PASSWORD) return { kind: 'wrongPassword', key, code, retryable: false };
  if (key === NOT_FOUND) return { kind: 'notAnswering', key, code, retryable: true };
  if (key === 'viewer:errors.accessRequired') return { kind: 'noAccess', key, code, retryable: false };
  const transient = ['viewer:errors.challengeExpired', 'viewer:errors.accessNotConfirmed', 'viewer:errors.accessCheckFailed'];
  return { kind: 'other', key, code, retryable: transient.includes(key) };
}
