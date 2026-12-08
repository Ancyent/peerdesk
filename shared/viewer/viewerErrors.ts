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
