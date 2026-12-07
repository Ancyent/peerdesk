import { useTranslation } from 'react-i18next';
import { IdentitySection } from '../components/themes/IdentitySection';
import { ThemeGallery } from '../components/themes/ThemeGallery';

interface Props {
  onBack: () => void;
}

/** Appearance: the theme gallery and, next to it, the account's identity
 *  (the Branding fields), so everything about the look lives in one place.
 *  Admin-only, like the endpoints behind both sections. The route stays
 *  /branding so existing links and the ?theme=off example keep working. */
export function BrandingPage({ onBack }: Props) {
  const { t } = useTranslation('themes');

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 1040, margin: '0 auto', padding: '24px 16px', minHeight: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 28, paddingBottom: 16, borderBottom: '1px solid var(--border-dim)' }}>
        <button onClick={onBack} title={t('themes:back')} aria-label={t('themes:back')}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-2)', fontSize: 20, lineHeight: 1, padding: '0 4px' }}>
          ←
        </button>
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 600, color: 'var(--text-1)' }}>{t('themes:title')}</h1>
      </div>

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
