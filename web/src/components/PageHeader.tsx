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
  /** Before the title, for a control that belongs to the header itself. */
  leading?: ReactNode;
}

/** The header every dashboard page opens with, so each page starts with a
 *  left-aligned h2 of the same size and the same space below it. */
export function PageHeader({ title, subtitle, meta, actions, leading }: Props) {
  return (
    <header style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        {leading}
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text-1)' }}>{title}</h2>
        {meta}
        {actions && (
          <div className="pd-page-header-actions" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {actions}
          </div>
        )}
      </div>
      {subtitle && <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-2)' }}>{subtitle}</p>}
    </header>
  );
}
