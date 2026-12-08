import type { CSSProperties } from 'react';

/** The grid every list of machine cards uses (Machines, Organization). The
 *  min() lets a single card shrink below 265px on a phone instead of
 *  overflowing the page. */
export const MACHINE_GRID: CSSProperties = {
  display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(265px, 100%), 1fr))', gap: 14,
};
