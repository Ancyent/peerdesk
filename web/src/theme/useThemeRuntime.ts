import { useEffect } from 'react';
import { useBrandingReload } from '../branding/BrandingContext';
import { mountTargetTheme, syncWebTheme } from './themeRuntime';

/** Keep the page's theme and branding on the signed-in account, and add the
 *  in-session stylesheet only while a session is open.
 *
 *  Before sign-in `accountId` is null and both follow the server's default
 *  account, which is what the sign-in page of a single-tenant install shows. */
export function useThemeRuntime(accountId: string | null, inSession: boolean): void {
  const reloadBranding = useBrandingReload();

  useEffect(() => {
    syncWebTheme(accountId);
    void reloadBranding(accountId);
  }, [accountId, reloadBranding]);

  useEffect(() => {
    if (!inSession) return undefined;
    return mountTargetTheme('appViewer', accountId);
  }, [inSession, accountId]);
}
