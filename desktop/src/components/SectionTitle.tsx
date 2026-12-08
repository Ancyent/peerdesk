import type { CSSProperties, ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Lets a caller point aria-labelledby at the title (e.g. a RadioGroup). */
  id?: string;
  /** A heading by default. A row that holds more than a title (the
   *  permissions table header with its column labels) passes 'div'. */
  as?: 'h3' | 'div';
  /** Layout only (spacing, flex). Colours come from the theme tokens. */
  style?: CSSProperties;
}

/** The small uppercase header above a group of settings. One declaration for
 *  what used to be copy-pasted into every settings panel and the log panel. */
export function SectionTitle({ children, id, as = 'h3', style }: Props) {
  const Tag = as;
  return (
    <Tag
      id={id}
      style={{
        margin: '0 0 10px',
        fontSize: 10,
        color: 'var(--text-2)',
        letterSpacing: 1,
        fontWeight: 600,
        paddingBottom: 6,
        borderBottom: '1px solid var(--border-dim)',
        textTransform: 'uppercase',
        ...style,
      }}
    >
      {children}
    </Tag>
  );
}
