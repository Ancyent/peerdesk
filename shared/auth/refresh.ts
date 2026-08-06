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
      deps.clearTokens();
      throw e;
    }
  });
}
