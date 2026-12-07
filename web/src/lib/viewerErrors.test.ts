import { describe, it, expect } from 'vitest';
import { viewerErrorKey, isWrongPasswordKey } from './viewerErrors';

describe('viewerErrorKey', () => {
  it.each([
    ['unauthorized', 'dashboard:viewer.errors.wrongCredentials'],
    ['auth_failed', 'dashboard:viewer.errors.wrongCredentials'],
    ['not_found', 'dashboard:viewer.errors.machineNotFound'],
    ['agent_not_found', 'dashboard:viewer.errors.machineNotFound'],
    ['hmac_not_configured', 'dashboard:viewer.errors.hmacNotConfigured'],
    ['nonce_expired_or_not_issued', 'dashboard:viewer.errors.challengeExpired'],
    ['ticket_required', 'dashboard:viewer.errors.accessRequired'],
    ['ticket_invalid', 'dashboard:viewer.errors.accessNotConfirmed'],
    ['ticket_check_failed', 'dashboard:viewer.errors.accessCheckFailed'],
    ['invalid_json', 'dashboard:viewer.errors.generic'],
    ['missing_field:sdp', 'dashboard:viewer.errors.generic'],
    ['something_new', 'dashboard:viewer.errors.generic'],
  ])('%s', (code, key) => {
    expect(viewerErrorKey(code)).toBe(key);
  });

  it('flags only wrong-password keys', () => {
    expect(isWrongPasswordKey(viewerErrorKey('auth_failed'))).toBe(true);
    expect(isWrongPasswordKey(viewerErrorKey('unauthorized'))).toBe(true);
    expect(isWrongPasswordKey(viewerErrorKey('not_found'))).toBe(false);
  });
});
