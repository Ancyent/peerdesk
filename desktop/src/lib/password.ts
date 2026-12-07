/**
 * Client-side mirror of the agent's rules for a chosen connect password
 * (agent/src/password.rs), for instant feedback while typing. The backend
 * checks again and stays authoritative; its error codes are the same.
 */

export const MIN_PASSWORD_CHARS = 8;
/** bcrypt only checks the first 72 bytes. */
export const MAX_PASSWORD_BYTES = 72;

export type PasswordErrorCode =
  | 'password_too_short'
  | 'password_too_long'
  | 'password_edge_whitespace'
  | 'password_control_char'
  | 'password_mismatch';

const CONTROL = /\p{Cc}/u;

/** The first rule `password` breaks, or null. Same order as the agent. */
export function validatePassword(password: string): PasswordErrorCode | null {
  if (CONTROL.test(password)) return 'password_control_char';
  if (password.trim() !== password) return 'password_edge_whitespace';
  // Code points, like Rust's chars().count().
  if ([...password].length < MIN_PASSWORD_CHARS) return 'password_too_short';
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) return 'password_too_long';
  return null;
}

export function validatePasswordPair(password: string, confirm: string): PasswordErrorCode | null {
  return validatePassword(password) ?? (password === confirm ? null : 'password_mismatch');
}

const KNOWN: readonly string[] = [
  'password_too_short',
  'password_too_long',
  'password_edge_whitespace',
  'password_control_char',
  'password_mismatch',
];

/**
 * i18n key (settings namespace) for an error from `set_password`, or null when
 * it is not one of the known codes (then the raw message is shown).
 */
export function passwordErrorKey(code: string): string | null {
  if (KNOWN.includes(code)) return `settings:access.password.errors.${code}`;
  if (code === 'service_managed') return 'settings:access.password.errors.service_managed';
  return null;
}
