import { describe, it, expect } from 'vitest';
import { passwordErrorKey, validatePassword, validatePasswordPair, MAX_PASSWORD_BYTES } from './password';
import en from '../i18n/locales/en/settings.json';
import ro from '../i18n/locales/ro/settings.json';

describe('validatePassword (mirrors agent/src/password.rs)', () => {
  it('accepts a reasonable password', () => {
    expect(validatePassword('correct horse')).toBeNull();
    expect(validatePassword('abcd2345')).toBeNull();
    // Characters, not UTF-16 units or bytes, count towards the minimum.
    expect(validatePassword('éèüöéèüö')).toBeNull();
  });

  it('refuses a short one', () => {
    expect(validatePassword('')).toBe('password_too_short');
    expect(validatePassword('abc2345')).toBe('password_too_short');
  });

  it('refuses more bytes than bcrypt checks', () => {
    expect(validatePassword('a'.repeat(MAX_PASSWORD_BYTES))).toBeNull();
    expect(validatePassword('a'.repeat(MAX_PASSWORD_BYTES + 1))).toBe('password_too_long');
    expect(validatePassword('é'.repeat(37))).toBe('password_too_long');
  });

  it('refuses edge whitespace and control characters', () => {
    expect(validatePassword(' abcdefgh')).toBe('password_edge_whitespace');
    expect(validatePassword('abcdefgh ')).toBe('password_edge_whitespace');
    expect(validatePassword('abcd\tefgh')).toBe('password_control_char');
  });

  it('requires both entries to match', () => {
    expect(validatePasswordPair('abcdefgh', 'abcdefgh')).toBeNull();
    expect(validatePasswordPair('abcdefgh', 'abcdefgX')).toBe('password_mismatch');
    expect(validatePasswordPair('short', 'other')).toBe('password_too_short');
  });
});

describe('passwordErrorKey', () => {
  it('maps every backend code to a message present in both catalogs', () => {
    for (const code of [
      'password_too_short',
      'password_too_long',
      'password_edge_whitespace',
      'password_control_char',
      'password_mismatch',
      'service_managed',
    ]) {
      const key = passwordErrorKey(code);
      expect(key).not.toBeNull();
      const leaf = key!.split('.').pop()!;
      expect((en.access.password.errors as Record<string, string>)[leaf]).toBeTruthy();
      expect((ro.access.password.errors as Record<string, string>)[leaf]).toBeTruthy();
    }
  });

  it('leaves unknown errors to be shown as they are', () => {
    expect(passwordErrorKey('disk full')).toBeNull();
  });
});
