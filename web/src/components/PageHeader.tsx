import type { ReactNode } from 'react';

interface Props {
  title: ReactNode;
  /** One line of explanation under the title. */
  subtitle?: ReactNode;
  /** Inline next to the title: counts, status pills, a version tag. */
  meta?: ReactNode;
  /** Right-aligned controls (a search field, a button). On a narrow screen
   *  they drop to a full-width line of their own. */
  actions?: ReactNode;
}

export function PageTitle({ children }: { children: ReactNode }) {
  return <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: '-0.01em', color: 'var(--text-1)' }}>{children}</h1>;
}

/** The header every other page opens with, the size of the machine list's. */
export function PageHeader({ title, subtitle, meta, actions }: Props) {
  return (
    <header>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <PageTitle>{title}</PageTitle>
        {meta}
        {actions && (
          <div className="pd-page-header-actions" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {actions}
          </div>
        )}
      </div>
      {subtitle && <p style={{ maxWidth: 640, margin: '4px 0 0', color: 'var(--text-2)' }}>{subtitle}</p>}
    </header>
  );
}
