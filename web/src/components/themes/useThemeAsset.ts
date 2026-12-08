import { useEffect, useState } from 'react';
import { api } from '../../api/client';

export type AssetState = { url: string | null; failed: boolean };

/** An object URL for a theme asset, fetched with the bearer token.
 *
 *  An inactive theme's assets are readable only by members of its account,
 *  and an <img src> cannot send the token, so previews are fetched and shown
 *  as blobs. The object URL is revoked when the path changes or on unmount. */
export function useThemeAsset(token: string | null, relativePath: string | null): AssetState {
  // Tagged with the path it belongs to, so a result for a previous path is
  // never shown for the current one (and no reset is needed on change).
  const [loaded, setLoaded] = useState<{ path: string; url: string | null; failed: boolean } | null>(null);

  useEffect(() => {
    if (!token || !relativePath) return undefined;
    let cancelled = false;
    let objectUrl: string | null = null;
    api.themes.asset(token, relativePath)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ path: relativePath, url: objectUrl, failed: false });
      })
      .catch(() => { if (!cancelled) setLoaded({ path: relativePath, url: null, failed: true }); });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [token, relativePath]);

  if (!loaded || loaded.path !== relativePath || !token) return { url: null, failed: false };
  return { url: loaded.url, failed: loaded.failed };
}
