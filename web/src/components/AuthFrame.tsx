import type { FormEvent, ReactNode } from 'react';
import { InlineError } from '@pd/ui';
import { useBrandingContext } from '../branding/BrandingContext';
import { brandLogo } from '../hooks/useBranding';

/** The page around signing in, registering and accepting an invitation: whose
 *  server this is, what is asked, one card, and the way out under it. */
export function AuthFrame({ title, error, onSubmit, children, foot }: {
  title: string; error?: string | null; onSubmit: () => void; children: ReactNode; foot?: ReactNode;
}) {
  const branding = useBrandingContext();
  const { brand_name } = branding;
  // The override logo, else the active theme's, else null for the built-in mark.
  const logo = brandLogo(branding);
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit(); };
  return (
    <main style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 20,
      boxSizing: 'border-box', minHeight: '100vh', padding: '24px 16px', fontSize: 14, color: 'var(--text-1)',
    }}>
      {/* A white-labelled deployment keeps its own logo, or its own name as
          text. The PeerDesk wordmark above someone else's product name would
          be wrong. */}
      {logo
        ? <img src={logo} alt={brand_name} style={{ height: 48, objectFit: 'contain', maxWidth: 220 }} />
        : !brand_name || brand_name === 'PeerDesk'
          ? <img src="/peerdesk-wordmark-350x64.png" alt="PeerDesk" style={{ height: 44, objectFit: 'contain', maxWidth: 260 }} />
          : <p style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{brand_name}</p>}
      <form onSubmit={submit} style={{
        display: 'grid', gap: 14, boxSizing: 'border-box', width: 'min(360px, 100%)', padding: 24,
        background: 'var(--bg-surface)', borderRadius: 14, boxShadow: '0 0 0 1px var(--border-dim)',
      }}>
        <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, letterSpacing: '-0.01em' }}>{title}</h1>
        {children}
        <InlineError size={13}>{error}</InlineError>
      </form>
      {foot && <p style={{ maxWidth: 360, margin: 0, fontSize: 13, textAlign: 'center', color: 'var(--text-2)' }}>{foot}</p>}
    </main>
  );
}

/** A link in the sentence under the card. */
export function FootLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} style={{ padding: 0, font: 'inherit', fontWeight: 500, color: 'var(--accent)', background: 'none', border: 0, cursor: 'pointer' }}>
      {children}
    </button>
  );
}
