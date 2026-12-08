import { useTranslation } from 'react-i18next';
import { IdentitySection } from '../components/themes/IdentitySection';
import { ThemeGallery } from '../components/themes/ThemeGallery';
import { PageHeader } from '../components/PageHeader';

/** Appearance: the theme gallery and, next to it, the account's identity
 *  (the Branding fields), so everything about the look lives in one place.
 *  Admin-only, like the endpoints behind both sections. The route stays
 *  /branding so existing links and the ?theme=off example keep working. */
export function BrandingPage() {
  const { t } = useTranslation('themes');

  return (
    <div style={{ padding: '20px 24px', maxWidth: 1040, minHeight: '100%' }}>
      <PageHeader title={t('themes:title')} />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 40, alignItems: 'flex-start' }}>
        <div style={{ flex: '2 1 520px', minWidth: 0 }}>
          <ThemeGallery />
        </div>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <IdentitySection />
        </div>
      </div>
    </div>
  );
}
