/** The password was right, and the account also wants the code from an
 *  authenticator app; none was given. */
export class TwoFactorRequiredError extends Error {}
/** The password was right, the code was not. */
export class WrongCodeError extends Error {}
