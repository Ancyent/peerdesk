import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBrandingContext } from '../branding/BrandingContext';
import { brandLogo } from '../hooks/useBranding';
import { InlineError } from '@pd/ui';

interface Props {
  onConnect: (peerId: string, password: string, remember: boolean) => void;
  error?: string;
  initialPeerId?: string;
  canSave?: boolean;
}

export function ConnectForm({ onConnect, error, initialPeerId, canSave }: Props) {
  const { t } = useTranslation('connect');
  const [peerId, setPeerId] = useState(initialPeerId ?? '');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const peerIdField = useId();
  const passwordField = useId();

  useEffect(() => { setPeerId(initialPeerId ?? ''); }, [initialPeerId]);
  const branding = useBrandingContext();
  const { brand_name } = branding;
  // The override logo, else the active theme's, else null for the built-in mark.
  const logo_data_url = brandLogo(branding);

  const inp: React.CSSProperties = {
    padding: '10px 14px', fontSize: 15,
    borderRadius: 8, border: '1px solid var(--border-dim)',
    background: 'var(--bg-hover)', color: 'var(--text-1)',
    width: '100%', boxSizing: 'border-box' as const,
    transition: 'border-color 0.2s',
  };

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      justifyContent: 'center', minHeight: '100vh',
      padding: 16, boxSizing: 'border-box',
      fontFamily: 'system-ui, sans-serif',
    }}>
      <div style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-dim)',
        borderRadius: 16, padding: '36px 32px',
        // Border-box, so the padding counts inside the width and the card
        // never pushes past a phone screen.
        width: 'min(340px, 100%)', boxSizing: 'border-box', boxShadow: '0 8px 40px rgba(0,0,0,0.4)',
      }}>
        {/* Logo / Brand */}
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          {logo_data_url
            ? <img src={logo_data_url} alt={brand_name} style={{ height: 40, objectFit: 'contain', maxWidth: 160 }} />
            : <div style={{
                fontSize: 22, fontWeight: 700,
                // Same fix as AppShell.tsx:132 - the literal pair was tuned for
                // a dark backdrop and turned near-invisible in the light theme.
                background: 'linear-gradient(90deg, var(--accent), var(--accent-2))',
                WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
              }}>{brand_name || 'PeerDesk'}</div>
          }
          <p style={{ color: 'var(--text-3)', margin: '8px 0 0', fontSize: 13 }}>
            {t('connect:subtitle')}
          </p>
        </div>

        {error && (
          <div style={{
            marginBottom: 16, padding: '10px 14px',
            background: 'var(--red-bg)', border: '1px solid rgba(248,113,113,0.3)',
            borderRadius: 8,
          }}>
            <InlineError size={13}>{error}</InlineError>
          </div>
        )}

        <form onSubmit={e => { e.preventDefault(); onConnect(peerId, password, remember); }}
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label htmlFor={peerIdField} style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 6 }}>
              {t('connect:peerIdLabel')}
            </label>
            <input
              id={peerIdField}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder={t('connect:peerIdPlaceholder')}
              value={peerId}
              onChange={e => setPeerId(e.target.value.replace(/\D/g, '').slice(0, 9))}
              style={{ ...inp, fontSize: 20, letterSpacing: 6, textAlign: 'center', fontFamily: 'monospace' }}
              maxLength={9}
              required
              autoFocus
            />
          </div>
          <div>
            <label htmlFor={passwordField} style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 6 }}>
              {t('connect:passwordLabel')}
            </label>
            <input
              id={passwordField}
              type="password"
              placeholder={t('connect:passwordPlaceholder')}
              value={password}
              onChange={e => setPassword(e.target.value)}
              style={inp}
              required
            />
          </div>
          {canSave && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--text-2)', cursor: 'pointer' }}>
              <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
              {t('connect:rememberPassword')}
            </label>
          )}
          <button
            type="submit"
            disabled={peerId.length !== 9}
            style={{
              padding: '11px', fontSize: 14, borderRadius: 9, border: 'none',
              background: peerId.length === 9
                ? 'linear-gradient(135deg, var(--accent), var(--accent-2))'
                : 'var(--bg-hover)',
              color: peerId.length === 9 ? 'var(--text-1)' : 'var(--text-3)',
              fontWeight: 700, cursor: peerId.length === 9 ? 'pointer' : 'not-allowed',
              boxShadow: peerId.length === 9 ? '0 2px 12px rgba(0,200,150,0.4)' : 'none',
              transition: 'all 0.2s',
            }}
          >
            {peerId.length === 9 ? t('connect:connect') : t('connect:enterId')}
          </button>
        </form>
      </div>
    </div>
  );
}
