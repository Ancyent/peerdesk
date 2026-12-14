/** Authentication logic shared by the web app and the Tauri app.
 *
 *  Everything here is pure: no React, no app-specific fetch, no DOM beyond the
 *  Storage interface that tokenStore takes as a parameter. That is what lets
 *  one implementation serve two apps whose API base URLs differ — the web's is
 *  a build constant, the desktop's comes from the agent's config at runtime.
 */

/** Bumped only when the shared surface changes incompatibly. Also serves as
 *  the smoke value proving the @pd/auth alias resolves in a consuming app. */
export const SHARED_AUTH_VERSION = 1;

export type { Tokens, Stores } from './tokenStore';
export {
  pickStorage, writeTokens, readTokens, clearTokens,
  getTokens, setTokens, clear, getStorageKind,
} from './tokenStore';

export { tokenExpiringSoon, accountIdFromToken, userIdFromToken, sameIdentity } from './jwt';
export { isIdleExpired, IDLE_THRESHOLD_MS } from './idle';
export { singleFlight } from './singleFlight';

export type { RefreshDeps } from './refresh';
export { createRefresher } from './refresh';

export { obtainConnectTicket, CONNECT_TICKET_TIMEOUT_MS } from './connectTicket';
