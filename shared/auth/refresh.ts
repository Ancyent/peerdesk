import { singleFlight } from './singleFlight';
import type { Tokens } from './tokenStore';

export interface RefreshDeps {
  getTokens: () => Tokens | null;
  setTokens: (t: Tokens) => void;
  clearTokens: () => void;
  /** Performs the POST. The two apps differ here and only here: the web has a
   *  build-time base URL, the desktop's comes from the agent's config at
   *  runtime, so the transport is injected rather than assumed. */
  post: (refreshToken: string) => Promise<{ access_token: string; refresh_token: string }>;
  /** Decides whether a failed refresh ends the session. Defaults to always:
   *  the desktop treats any failure as the end. The web passes a predicate
   *  that clears only when the server refused, so a network blip (a laptop
   *  waking with no Wi-Fi) does not wipe a session that is still valid. */
  shouldClear?: (e: unknown) => boolean;
}

export function createRefresher(deps: RefreshDeps): () => Promise<void> {
  return singleFlight(async (): Promise<void> => {
    const tokens = deps.getTokens();
    if (!tokens) throw new Error('no refresh token');
    try {
      const res = await deps.post(tokens.refresh);
      deps.setTokens({ access: res.access_token, refresh: res.refresh_token });
    } catch (e) {
      // A refresh the server refused means the session is over. Leaving the
      // dead pair in storage would make every later request retry against a
      // token that can never work.
      if (deps.shouldClear?.(e) ?? true) deps.clearTokens();
      throw e;
    }
  });
}
