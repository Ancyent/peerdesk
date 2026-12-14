import type { ReactNode } from 'react';
import { UpdateBadge } from './UpdateBadge';
import { isMac } from '../lib/platform';
import { MAC_BAR, MAC_BUTTONS, useMacButtons } from './macButtons';
import { WindowControls } from './WindowControls';

/** Custom frameless title bar — replaces the native OS chrome with the
 *  PeerDesk dark theme. Window controls are wired to the Tauri window API;
 *  the bar background is a Tauri drag region so the window stays movable. */
export function TitleFrame({ children, extra }: { children: ReactNode; extra?: ReactNode }) {
  const macButtons = useMacButtons();
  return (
    <div
      data-tauri-drag-region
      style={{
        height: isMac ? MAC_BAR : 34,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: 'var(--bg-sidebar)',
        borderBottom: '1px solid var(--border-dim)',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      {/* pointerEvents none: the bar itself is what gets dragged. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, paddingLeft: macButtons ? MAC_BUTTONS : 12, pointerEvents: 'none' }}>
        {children}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', alignSelf: 'stretch' }}>
        {extra}
        <WindowControls />
      </div>
    </div>
  );
}

export function TitleBar() {
  return (
    <TitleFrame extra={<UpdateBadge />}>
      <span
        style={{
          width: 9,
          height: 9,
          borderRadius: '50%',
          background: 'var(--accent)',
          boxShadow: '0 0 8px 1px color-mix(in srgb, var(--accent) 70%, transparent)',
        }}
      />
      <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: 1.5, color: 'var(--text-1)' }}>
        Peer<span style={{ color: 'var(--accent)' }}>Desk</span>
      </span>
    </TitleFrame>
  );
}
