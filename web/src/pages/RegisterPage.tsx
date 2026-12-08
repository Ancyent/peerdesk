import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/useAuth';
import { localizeError } from '../api/errors';
import { useBrandingContext } from '../branding/BrandingContext';
import { brandLogo } from '../hooks/useBranding';
import { Button, InlineError, Input } from '@pd/ui';

interface Props {
  onGoLogin: () => void;
}

export function RegisterPage({ onGoLogin }: Props) {
  const { t } = useTranslation('auth');
  const { register } = useAuth();
  const branding = useBrandingContext();
  const { brand_name } = branding;
  // The override logo, else the active theme's, else null for the built-in mark.
  const logo_data_url = brandLogo(branding);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await register(email, name, password, true);
    } catch (err) {
      setError(localizeError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', minHeight:'100vh', gap:16, padding:16, boxSizing:'border-box' }}>
      {logo_data_url
        ? <img src={logo_data_url} alt={brand_name} style={{ height: 48, objectFit: 'contain', maxWidth: 200 }} />
        : <h1 style={{ margin:0, color:'var(--text-1)' }}>{brand_name}</h1>
      }
      <p style={{ color:'var(--text-2)', margin:0 }}>{t('auth:register.subtitle')}</p>
      <InlineError>{error}</InlineError>
      <form onSubmit={handleSubmit} style={{ display:'flex', flexDirection:'column', gap:12, width:'min(300px, 100%)', boxSizing:'border-box', background:'var(--bg-surface)', padding:24, borderRadius:10, border:'1px solid var(--border-dim)' }}>
        <Input type="text" label={t('auth:fields.fullName')} value={name} onChange={setName} autoComplete="name"
          style={{ padding:'10px 12px', fontSize:15, borderRadius:6 }} />
        <Input type="email" label={t('auth:fields.email')} value={email} onChange={setEmail} autoComplete="email"
          style={{ padding:'10px 12px', fontSize:15, borderRadius:6 }} />
        <Input type="password" label={t('auth:fields.passwordMin')} value={password} onChange={setPassword} autoComplete="new-password"
          style={{ padding:'10px 12px', fontSize:15, borderRadius:6 }} />
        {/* The kit Input takes no `required` or `minLength`, so the button
            waits for a complete form instead of the browser's validation. */}
        <Button type="submit" disabled={loading || !name || !email || password.length < 8} style={{ padding: 10, fontSize: 15, borderRadius: 6 }}>
          {loading ? t('auth:register.submitting') : t('auth:register.submit')}
        </Button>
      </form>
      <p style={{ color:'var(--text-2)', fontSize:14, margin:0 }}>
        {t('auth:register.haveAccount')}{' '}
        <button onClick={onGoLogin} style={{ background:'none', border:'none', color:'var(--accent)', cursor:'pointer', fontSize:14, padding:0 }}>
          {t('auth:register.signInLink')}
        </button>
      </p>
    </div>
  );
}
