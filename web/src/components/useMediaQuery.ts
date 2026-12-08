import { useCallback, useSyncExternalStore } from 'react';

/** Below this width the dashboard switches to its narrow layout: the sidebar
 *  becomes a drawer and side panels stack. Keep in step with the
 *  `@media (max-width: 720px)` block in branding.css. */
export const NARROW_QUERY = '(max-width: 720px)';

const hasMatchMedia = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function';

/** Whether a CSS media query currently matches, updated live. Without
 *  matchMedia (an old test environment) it reports false: the wide layout. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    if (!hasMatchMedia()) return () => {};
    const mql = window.matchMedia(query);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, [query]);
  return useSyncExternalStore(
    subscribe,
    () => hasMatchMedia() && window.matchMedia(query).matches,
    () => false,
  );
}
