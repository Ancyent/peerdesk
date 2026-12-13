import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { Icon } from '@pd/machines';
import { useBrandingContext } from '../branding/BrandingContext';
import { brandLogo } from '../hooks/useBranding';
import type { ListId } from '../machines/lists';
import { isPlainLeftClick, pathFor } from '../routing/paths';
import { AccountMenu } from './AccountMenu';
import { AccountSwitcher } from './AccountSwitcher';
import { SideNav } from './SideNav';
import { ThemeOffBanner } from './themes/ThemeEscapeHatch';
import { useShellStyles } from './shellStyles';
import { NARROW_QUERY, useMediaQuery } from './useMediaQuery';

export type AppPage = 'machines' | 'organization' | 'api-keys' | 'downloads' | 'branding' | 'settings' | 'team' | 'account-settings';

interface Props {
  page: AppPage;
  /** The list that is open, on the machines page. */
  list?: ListId | null;
  onNavigate: (page: AppPage, params?: Record<string, string>) => void;
  contextPanel?: ReactNode;
  children: ReactNode;
}

const COLLAPSED_KEY = 'sidebar-collapsed';
/** Beside the menu and a side panel there would be no room for a list. */
const FOLD_PANEL_QUERY = '(max-width: 1000px)';

const wasCollapsed = () => {
  try { return localStorage.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
};

export function AppShell({ page, list = null, onNavigate, contextPanel, children }: Props) {
  useShellStyles();
  const { t } = useTranslation('nav');
  const branding = useBrandingContext();
  const brandName = branding.brand_name || 'PeerDesk';
  // The override logo, else the active theme's. Our mark only stands in where
  // nobody put a name of their own.
  const logo = brandLogo(branding) ?? (brandName === 'PeerDesk' ? '/peerdesk-icon-64x64.png' : null);

  const [collapsed, setCollapsed] = useState(wasCollapsed);
  useEffect(() => {
    try { localStorage.setItem(COLLAPSED_KEY, String(collapsed)); } catch { /* not kept */ }
  }, [collapsed]);

  // Narrow screens: the menu is an off-canvas drawer behind a button, and the
  // context panel folds above the content instead of taking a column.
  const isNarrow = useMediaQuery(NARROW_QUERY);
  const foldPanel = useMediaQuery(FOLD_PANEL_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  // Leaving the narrow layout drops the drawer, so it cannot reappear stale.
  if (!isNarrow && drawerOpen) setDrawerOpen(false);
  const drawerShown = isNarrow && drawerOpen;
  const rail = collapsed && !isNarrow;
  const sidebarId = useId();
  const panelId = useId();
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);

  // The drawer takes focus when it opens and gives it back on Escape. While
  // the account menu is open, Escape belongs to that.
  useEffect(() => {
    if (drawerShown) sidebarRef.current?.querySelector<HTMLElement>('nav a')?.focus();
  }, [drawerShown]);
  useEffect(() => {
    if (!drawerShown || accountOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDrawerOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerShown, accountOpen]);

  const navigate = useCallback((p: AppPage, params?: Record<string, string>) => {
    setDrawerOpen(false);
    if (params) onNavigate(p, params); else onNavigate(p);
  }, [onNavigate]);

  // Wide: a column of its own that can fold to a rail. Narrow: a drawer off
  // the left edge, hidden (and so out of the tab order) until it is opened.
  const sideStyle: CSSProperties = isNarrow
    ? {
        position: 'fixed', top: 0, bottom: 0, left: 0, zIndex: 60,
        width: 280, maxWidth: '85vw',
        transform: drawerShown ? 'translateX(0)' : 'translateX(-100%)',
        visibility: drawerShown ? 'visible' : 'hidden',
        transition: 'transform 0.25s ease, visibility 0.25s',
      }
    : { position: 'relative', zIndex: 5, flex: 'none', width: rail ? 60 : 256 };
  const foldLabel = collapsed ? t('nav:expandSidebar') : t('nav:collapseSidebar');

  return (
    <div style={{ display: 'flex', flexDirection: isNarrow ? 'column' : 'row', height: '100dvh', overflow: 'hidden' }}>
      {isNarrow && (
        <div data-testid="shell-topbar" style={{
          display: 'flex', flex: 'none', alignItems: 'center', gap: 10, boxSizing: 'border-box', minHeight: 52, padding: '6px 10px',
          background: 'var(--chrome-bg)', backdropFilter: 'var(--chrome-blur)', WebkitBackdropFilter: 'var(--chrome-blur)',
          borderBottom: '1px solid var(--border-dim)',
        }}>
          <button
            ref={menuButtonRef} type="button"
            aria-label={t('nav:menu')} aria-expanded={drawerShown} aria-controls={sidebarId}
            onClick={() => setDrawerOpen(o => !o)}
            style={{ display: 'grid', placeItems: 'center', width: 40, height: 40, color: 'var(--text-1)', background: 'transparent', border: 0, borderRadius: 10, cursor: 'pointer' }}
          ><Icon name="menu" size={20} /></button>
          <strong style={{ fontSize: 16, color: 'var(--text-1)' }}>{brandName}</strong>
        </div>
      )}

      {drawerShown && (
        <div data-testid="drawer-scrim" aria-hidden onClick={() => setDrawerOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 55, background: 'rgb(0 0 0 / 0.45)' }} />
      )}

      <div id={sidebarId} ref={sidebarRef} data-testid="sidebar" data-open={isNarrow ? String(drawerShown) : undefined} style={sideStyle}>
        {/* The drawer floats over the page, so its fill must hide it. */}
        <div data-pd-shell-side data-rail={rail ? '' : undefined} style={isNarrow
          ? { background: 'var(--bg-sidebar)' }
          : { background: 'var(--chrome-bg)', backdropFilter: 'var(--chrome-blur)', WebkitBackdropFilter: 'var(--chrome-blur)' }}>
          <div data-pd-shell-brand>
            {logo && <img src={logo} alt="" style={{ flex: 'none', width: 26, height: 26, objectFit: 'contain' }} />}
            <strong title={brandName}>{brandName}</strong>
            {!isNarrow && (
              <Button variant="icon" onClick={() => setCollapsed(c => !c)} title={foldLabel} aria-label={foldLabel} style={{ width: 30, height: 30 }}>
                <Icon name="panel" />
              </Button>
            )}
          </div>
          {/* Nothing for who is in one account only. */}
          {!rail && <AccountSwitcher />}
          <SideNav page={page} list={list} onNavigate={navigate} />
          <div data-pd-shell-foot>
            <AccountMenu onSettings={() => navigate('settings')} onOpenChange={setAccountOpen} />
            <a
              href={pathFor('settings')} title={t('nav:mySettings')} aria-label={t('nav:mySettings')} aria-current={page === 'settings' ? 'page' : undefined}
              onClick={e => { if (isPlainLeftClick(e)) { e.preventDefault(); navigate('settings'); } }}
              style={{ display: 'grid', flex: 'none', placeItems: 'center', width: 34, height: 34, borderRadius: 9, color: page === 'settings' ? 'var(--accent)' : 'var(--text-2)' }}
            ><Icon name="settings" /></a>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', flex: 1, flexDirection: foldPanel ? 'column' : 'row', minWidth: 0, minHeight: 0 }}>
        {/* Hidden rather than unmounted when folded, so the tree keeps what it
            has loaded and opened. */}
        {contextPanel && !foldPanel && (
          <div style={{ display: 'flex', flex: 'none', flexDirection: 'column', width: 240, overflow: 'hidden', background: 'var(--bg-surface)', borderRight: '1px solid var(--border-dim)' }}>
            {contextPanel}
          </div>
        )}
        {contextPanel && foldPanel && (
          <div style={{ flex: 'none', background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-dim)' }}>
            <button
              type="button" aria-expanded={panelOpen} aria-controls={panelId} onClick={() => setPanelOpen(o => !o)}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', padding: '10px 16px', font: 'inherit', fontSize: 13, fontWeight: 600, color: 'var(--text-1)', background: 'none', border: 'none', cursor: 'pointer' }}
            >
              {t('nav:contextPanel')}
              <span aria-hidden style={{ display: 'flex', color: 'var(--text-3)', transform: panelOpen ? 'rotate(90deg)' : undefined }}><Icon name="chevron" size={16} /></span>
            </button>
            <div id={panelId} data-testid="context-panel" style={{ display: panelOpen ? 'flex' : 'none', flexDirection: 'column', height: '45vh', overflow: 'hidden', borderTop: '1px solid var(--border-dim)' }}>
              {contextPanel}
            </div>
          </div>
        )}

        <main style={{ display: 'flex', flex: 1, flexDirection: 'column', minWidth: 0, minHeight: 0, overflow: 'auto' }}>
          <ThemeOffBanner />
          {children}
        </main>
      </div>
    </div>
  );
}
