import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, useNotify } from '@pd/ui';
import { api, type BrandingConfig } from '../../api/client';
import { localizeError } from '../../api/errors';
import { useAuth } from '../../auth/useAuth';
import { useBrandingReload } from '../../branding/BrandingContext';
import { DEFAULT_BRANDING } from '../../hooks/useBranding';
import { apiAssetUrl } from '../../theme/themeRuntime';

/** The account's identity: name, logo, accent colour.
 *
 *  These are an override layer over the active theme (server/api/routers/
 *  branding.py has the precedence). An empty field is not "blank", it is
 *  "use the theme's value", and the form shows that value as what is
 *  inherited. Saving sends an empty string for an empty field, which clears
 *  the override on the server. */
export function IdentitySection() {
  const { t } = useTranslation('branding');
  const { accessToken, activeAccountId } = useAuth();
  const { notify } = useNotify();
  const reloadBranding = useBrandingReload();
  const [loaded, setLoaded] = useState<BrandingConfig | null>(null);
  const [brandName, setBrandName] = useState('');
  const [accent, setAccent] = useState<string | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const take = (b: BrandingConfig) => {
    setLoaded(b);
    const o = b.overrides;
    setBrandName(o ? o.brand_name ?? '' : b.brand_name);
    setAccent(o ? o.accent_color : b.accent_color);
    setLogo(o ? o.logo_data_url : b.logo_data_url);
  };

  useEffect(() => {
    api.branding.get(activeAccountId)
      .then(take)
      // A failed load silently falls back to empty fields, which an admin who
      // has actually customized branding could mistake for "branding was
      // reset" and then overwrite by hitting Save.
      .catch((e) => notify.error(t('notify:branding.loadFailed'), { detail: localizeError(e) }));
  }, [activeAccountId]); // eslint-disable-line react-hooks/exhaustive-deps

  // What each field falls back to when not overridden: the active theme's
  // value, else the built-in theme's.
  const inheritedName = loaded?.theme?.brand_name ?? DEFAULT_BRANDING.brand_name;
  const inheritedAccent = loaded?.theme?.accent_color ?? DEFAULT_BRANDING.accent_color;
  const inheritedLogo = apiAssetUrl(loaded?.theme?.logo_url ?? null);

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      setError(t('branding:errors.logoTooLarge'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setLogo(reader.result as string);
    reader.readAsDataURL(file);
    setError('');
  };

  const send = async (body: { brand_name: string; accent_color: string; logo_data_url: string }) => {
    if (!accessToken) return null;
    const updated = await api.branding.update(accessToken, body);
    take(updated);
    await reloadBranding(activeAccountId);
    return updated;
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      await send({ brand_name: brandName.trim(), accent_color: accent ?? '', logo_data_url: logo ?? '' });
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('branding:errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    try {
      // Only reflected locally once the server has accepted it, so the form
      // never shows inherited values while the server still has overrides.
      await send({ brand_name: '', accent_color: '', logo_data_url: '' });
      notify.success(t('notify:branding.reset'));
    } catch (e) {
      notify.error(t('notify:branding.resetFailed'), { detail: localizeError(e) });
    }
  };

  const inputStyle: React.CSSProperties = {
    padding: '8px 12px', fontSize: 14, borderRadius: 6,
    border: '1px solid var(--border-dim)', width: '100%', boxSizing: 'border-box',
    background: 'var(--bg-surface)', color: 'var(--text-1)',
  };
  const label: React.CSSProperties = { display: 'block', fontSize: 14, fontWeight: 500, marginBottom: 8, color: 'var(--text-2)' };
  const hint: React.CSSProperties = { margin: '6px 0 0', fontSize: 12, color: 'var(--text-3)' };

  const shownLogo = logo ?? inheritedLogo;
  const shownAccent = accent ?? inheritedAccent;

  return (
    <section aria-labelledby="pd-identity-heading" style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 id="pd-identity-heading" style={{ margin: '0 0 4px', fontSize: 16, color: 'var(--text-1)' }}>{t('branding:title')}</h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-3)', lineHeight: 1.5 }}>{t('branding:intro')}</p>
      </div>

      {error && (
        <div style={{ background: 'var(--red-bg)', border: '1px solid var(--red)', borderRadius: 6, padding: '10px 14px' }}>
          <InlineError>{error}</InlineError>
        </div>
      )}

      {/* Logo */}
      <div>
        <label style={label}>{t('branding:logo.label')}</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {shownLogo && (
            <div style={{ border: '1px solid var(--border-dim)', borderRadius: 6, padding: 6, background: 'var(--bg-surface)' }}>
              <img src={shownLogo} alt={t('branding:logo.previewAlt')} style={{ height: 36, objectFit: 'contain', display: 'block' }} />
            </div>
          )}
          <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleLogoUpload} />
          <Button variant="secondary" onClick={() => fileRef.current?.click()}>
            {logo ? t('branding:logo.change') : t('branding:logo.upload')}
          </Button>
          {logo && (
            <Button variant="danger" onClick={() => setLogo(null)}>{t('branding:logo.remove')}</Button>
          )}
        </div>
        <p style={hint}>
          {!logo && inheritedLogo ? `${t('branding:logo.fromTheme')} · ` : ''}{t('branding:logo.hint')}
        </p>
      </div>

      {/* Brand name */}
      <div>
        <label style={label} htmlFor="pd-brand-name">{t('branding:brandName.label')}</label>
        <input
          id="pd-brand-name"
          type="text"
          value={brandName}
          onChange={e => setBrandName(e.target.value)}
          placeholder={inheritedName}
          style={inputStyle}
          maxLength={100}
        />
        <p style={hint}>
          {brandName.trim() ? t('branding:overrides') : t('branding:inherited', { value: inheritedName })}
        </p>
      </div>

      {/* Accent color */}
      <div>
        <label style={label} htmlFor="pd-accent">{t('branding:accentColor.label')}</label>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <input
            type="color"
            aria-label={t('branding:accentColor.label')}
            value={shownAccent.length === 7 ? shownAccent : DEFAULT_BRANDING.accent_color}
            onChange={e => setAccent(e.target.value)}
            style={{ width: 44, height: 38, borderRadius: 6, border: '1px solid var(--border-dim)', cursor: 'pointer', padding: 2 }}
          />
          <input
            id="pd-accent"
            type="text"
            value={accent ?? ''}
            onChange={e => setAccent(e.target.value || null)}
            placeholder={inheritedAccent}
            style={{ ...inputStyle, width: 120, fontFamily: 'monospace', fontSize: 13 }}
            maxLength={7}
          />
          {accent && (
            <Button variant="ghost" onClick={() => setAccent(null)}>{t('branding:accentColor.useTheme')}</Button>
          )}
        </div>
        <p style={hint}>
          {accent ? t('branding:overrides') : t('branding:inherited', { value: inheritedAccent })}
        </p>
      </div>

      {/* Live preview */}
      <div style={{ border: '1px solid var(--border-dim)', borderRadius: 8, overflow: 'hidden' }}>
        <div style={{ padding: '10px 14px', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-dim)' }}>
          <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-2)' }}>{t('branding:preview.label')}</span>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, background: 'var(--bg-hover)' }}>
          {shownLogo ? (
            <img src={shownLogo} alt={t('branding:logo.alt')} style={{ height: 44, objectFit: 'contain' }} />
          ) : (
            <span style={{ fontSize: 24, fontWeight: 700, color: 'var(--text-1)' }}>{brandName.trim() || inheritedName}</span>
          )}
          <span style={{
            padding: '10px 24px', background: shownAccent, color: 'var(--text-1)',
            borderRadius: 6, fontSize: 15, fontWeight: 500,
          }}>
            {t('branding:preview.connect')}
          </span>
        </div>
      </div>

      {/* Actions */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Button loading={saving} success={saved} onClick={() => void handleSave()} style={{ flex: 1 }}>
          {saved ? t('branding:actions.saved') : t('branding:actions.save')}
        </Button>
        <Button variant="secondary" onClick={() => void handleReset()}>{t('branding:actions.reset')}</Button>
      </div>
    </section>
  );
}
