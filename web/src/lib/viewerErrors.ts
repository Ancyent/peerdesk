// Maps a signaling error code sent to a viewer onto an i18n key.
const WRONG_PASSWORD = 'dashboard:viewer.errors.wrongCredentials';
const NOT_FOUND = 'dashboard:viewer.errors.machineNotFound';

export function viewerErrorKey(code: string): string {
  switch (code) {
    case 'unauthorized':
    case 'auth_failed':
      return WRONG_PASSWORD;
    case 'not_found':
    case 'agent_not_found':
      return NOT_FOUND;
    case 'hmac_not_configured':
      return 'dashboard:viewer.errors.hmacNotConfigured';
    case 'nonce_expired_or_not_issued':
      return 'dashboard:viewer.errors.challengeExpired';
    // Team access: signaling refused the join on the grant, not the password.
    case 'ticket_required':
      return 'dashboard:viewer.errors.accessRequired';
    case 'ticket_invalid':
      return 'dashboard:viewer.errors.accessNotConfirmed';
    case 'ticket_check_failed':
      return 'dashboard:viewer.errors.accessCheckFailed';
    default:
      return 'dashboard:viewer.errors.generic';
  }
}

export function isWrongPasswordKey(key: string): boolean {
  return key === WRONG_PASSWORD;
}
