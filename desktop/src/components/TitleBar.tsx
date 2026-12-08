import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getCurrentWindow } from '@tauri-apps/api/window';

const appWindow = getCurrentWindow();

/** Custom frameless title bar — replaces the native OS chrome with the
 *  PeerDesk dark theme. Window controls are wired to the Tauri window API;
 *  the bar background is a Tauri drag region so the window stays movable. */
export function TitleBar() {
  const { t } = useTranslation('app');
  const [maximized, setMaximized] = useState(false);

  // Silent throughout: window-chrome state sync (maximize icon), not a user
  // action — a failure just means the toggle icon may lag reality, which is
  // cosmetic and self-corrects on the next resize.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    appWindow.isMaximized().then(setMaximized).catch(() => {});
    appWindow
      .onResized(() => {
        appWindow.isMaximized().then(setMaximized).catch(() => {});
      })
      .then((u) => {
        unlisten = u;
      })
      .catch(() => {});
    return () => unlisten?.();
  }, []);

  const ctrlBase: React.CSSProperties = {
    width: 46,
    height: 34,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--text-2)',
    transition: 'background 120ms ease, color 120ms ease',
    outline: 'none',
  };

  const hover = (e: React.MouseEvent<HTMLButtonElement>, on: boolean, danger = false) => {
    const el = e.currentTarget;
    el.style.background = on ? (danger ? 'var(--red)' : 'var(--bg-hover)') : 'transparent';
    el.style.color = on ? (danger ? 'var(--danger-ink)' : 'var(--text-1)') : 'var(--text-2)';
  };

  return (
    <div
      data-tauri-drag-region
      style={{
        height: 34,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        background: 'var(--bg-sidebar)',
        borderBottom: '1px solid var(--border)',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      {/* Brand — left */}
      <div
        data-tauri-drag-region
        style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 12, pointerEvents: 'none' }}
      >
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
      </div>

      {/* Window controls — right */}
      <div style={{ display: 'flex' }}>
        <button
          style={ctrlBase}
          onMouseEnter={(e) => hover(e, true)}
          onMouseLeave={(e) => hover(e, false)}
          onClick={() => appWindow.minimize()}
          title={t('app:titlebar.minimize')}
          aria-label={t('app:titlebar.minimize')}
        >
          <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="5" width="9" height="1.2" fill="currentColor" /></svg>
        </button>
        <button
          style={ctrlBase}
          onMouseEnter={(e) => hover(e, true)}
          onMouseLeave={(e) => hover(e, false)}
          onClick={() => appWindow.toggleMaximize()}
          title={maximized ? t('app:titlebar.restore') : t('app:titlebar.maximize')}
          aria-label={maximized ? t('app:titlebar.restore') : t('app:titlebar.maximize')}
        >
          {maximized ? (
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.1">
              <rect x="2.2" y="1.2" width="6.2" height="6.2" /><rect x="1" y="3" width="6.2" height="6.2" style={{ fill: 'var(--bg-sidebar)' }} />
            </svg>
          ) : (
            <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.1">
              <rect x="1.2" y="1.2" width="8.6" height="8.6" />
            </svg>
          )}
        </button>
        <button
          style={ctrlBase}
          onMouseEnter={(e) => hover(e, true, true)}
          onMouseLeave={(e) => hover(e, false)}
          onClick={() => appWindow.close()}
          title={t('app:titlebar.close')}
          aria-label={t('app:titlebar.close')}
        >
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.2">
            <path d="M1.5 1.5 L9.5 9.5 M9.5 1.5 L1.5 9.5" />
          </svg>
        </button>
      </div>
    </div>
  );
}
