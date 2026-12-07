import { describe, it, expect } from 'vitest';
import { viewerErrorKey, isWrongPasswordKey } from './viewerErrors';

describe('viewerErrorKey', () => {
  it.each([
    ['unauthorized', 'viewer:errors.wrongPassword'],
    ['auth_failed', 'viewer:errors.wrongPassword'],
    ['not_found', 'viewer:errors.machineNotFound'],
    ['agent_not_found', 'viewer:errors.machineNotFound'],
    ['hmac_not_configured', 'viewer:errors.hmacNotConfigured'],
    ['nonce_expired_or_not_issued', 'viewer:errors.challengeExpired'],
    ['ticket_required', 'viewer:errors.accessRequired'],
    ['ticket_invalid', 'viewer:errors.accessNotConfirmed'],
    ['ticket_check_failed', 'viewer:errors.accessCheckFailed'],
    ['invalid_json', 'viewer:errors.generic'],
    ['missing_field:sdp', 'viewer:errors.generic'],
    ['something_new', 'viewer:errors.generic'],
  ])('%s', (code, key) => {
    expect(viewerErrorKey(code)).toBe(key);
  });

  it('flags only wrong-password keys', () => {
    expect(isWrongPasswordKey(viewerErrorKey('auth_failed'))).toBe(true);
    expect(isWrongPasswordKey(viewerErrorKey('unauthorized'))).toBe(true);
    expect(isWrongPasswordKey(viewerErrorKey('not_found'))).toBe(false);
  });
});
