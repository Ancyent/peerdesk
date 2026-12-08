import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type BrandingConfig } from '../api/client';
import { applyBranding, DEFAULT_BRANDING as DEFAULT } from '../hooks/useBranding';

// The default used to be declared a second time right here, and the two copies
// had already drifted apart in accent colour. applyBranding now compares the
// incoming accent against this exact object to decide whether to override the
// theme, so a second copy would silently break that check.

export const BrandingContext = createContext<BrandingConfig>(DEFAULT);

/** Reload the branding, for an account or (undefined) the one last asked
 *  for. Branding is public, so this works before sign-in as well. */
type Reload = (accountId?: string | null) => Promise<void>;

const ReloadContext = createContext<Reload>(async () => {});

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<BrandingConfig>(DEFAULT);
  const account = useRef<string | null>(null);
  // Only the latest request may land: switching accounts quickly must not let
  // a slow answer for the previous account overwrite the current one.
  const seq = useRef(0);

  const reload = useCallback<Reload>(async (accountId) => {
    if (accountId !== undefined) account.current = accountId;
    const mine = ++seq.current;
    try {
      const b = await api.branding.get(account.current);
      if (mine !== seq.current) return;
      setBranding(b);
      applyBranding(b);
    } catch {
      if (mine === seq.current) applyBranding(DEFAULT);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  return (
    <ReloadContext.Provider value={reload}>
      <BrandingContext.Provider value={branding}>
        {children}
      </BrandingContext.Provider>
    </ReloadContext.Provider>
  );
}

export function useBrandingContext(): BrandingConfig {
  return useContext(BrandingContext);
}

export function useBrandingReload(): Reload {
  return useContext(ReloadContext);
}
