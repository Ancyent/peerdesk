import type { CSSProperties } from 'react';

/** The one compact size for buttons that sit inside a tight row (a copy button
 *  next to a value, "Check for updates" beside its status line). Everything
 *  else uses the Button defaults from @pd/ui. Pass it as `style`. */
export const COMPACT_BUTTON: CSSProperties = { padding: '6px 12px', fontSize: 12, borderRadius: 7 };
