import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { styleOnce } from '@pd/ui';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isMac } from '../lib/platform';

/* Window controls keep their own look (flat, full bar height) rather than the
 * shared Button. Hover and focus live in a stylesheet, not in mouse handlers. */
const CSS = `
[data-pd-winctl] {
  width: 46px;
  height: 100%;
  min-height: 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: transparent;
  border: none;
  cursor: pointer;
  color: var(--text-2);
  transition: background-color 120ms ease, color 120ms ease;
}
[data-pd-winctl]:hover { background: var(--bg-hover); color: var(--text-1); }
[data-pd-winctl='danger']:hover { background: var(--red); color: var(--danger-ink); }
[data-pd-winctl]:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
@media (prefers-reduced-motion: reduce) {
  [data-pd-winctl] { transition: none; }
}
`;

/** Minimize, maximize and close, for windows without the system's own frame. A
 *  Mac window has its own (macButtons.ts). */
export const WindowControls = isMac ? () => null : Controls;

function Controls() {
  styleOnce('pd-desktop-winctl', CSS);
  const { t } = useTranslation('app');
  const [maximized, setMaximized] = useState(false);

  // Silent throughout: window-chrome state sync (maximize icon), not a user
  // action — a failure just means the toggle icon may lag reality, which is
  // cosmetic and self-corrects on the next resize.
  useEffect(() => {
    const appWindow = getCurrentWindow();
    let unlisten: (() => void) | undefined;
    const read = () => { appWindow.isMaximized().then(setMaximized).catch(() => {}); };
    read();
    appWindow.onResized(read).then((u) => { unlisten = u; }).catch(() => {});
    return () => unlisten?.();
  }, []);

  const size = t(maximized ? 'app:titlebar.restore' : 'app:titlebar.maximize');
  return (
    <div style={{ display: 'flex', alignSelf: 'stretch', flex: 'none' }}>
      <button type="button" data-pd-winctl onClick={() => getCurrentWindow().minimize()} title={t('app:titlebar.minimize')} aria-label={t('app:titlebar.minimize')}>
        <svg width="11" height="11" viewBox="0 0 11 11"><rect x="1" y="5" width="9" height="1.2" fill="currentColor" /></svg>
      </button>
      <button type="button" data-pd-winctl onClick={() => getCurrentWindow().toggleMaximize()} title={size} aria-label={size}>
        {maximized ? (
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.1">
            <path d="M3.4 2.8V1.2h6.4v6.4H8.2" /><rect x="1.2" y="3.2" width="6.4" height="6.4" />
          </svg>
        ) : (
          <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.1">
            <rect x="1.2" y="1.2" width="8.6" height="8.6" />
          </svg>
        )}
      </button>
      <button type="button" data-pd-winctl="danger" onClick={() => getCurrentWindow().close()} title={t('app:titlebar.close')} aria-label={t('app:titlebar.close')}>
        <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" strokeWidth="1.2">
          <path d="M1.5 1.5 L9.5 9.5 M9.5 1.5 L1.5 9.5" />
        </svg>
      </button>
    </div>
  );
}
