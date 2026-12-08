import { useState, useRef, useEffect, useId, type CSSProperties, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../auth/useAuth';
import { useBrandingContext } from '../branding/BrandingContext';
import { brandLogo } from '../hooks/useBranding';
import { ThemeOffBanner } from './themes/ThemeEscapeHatch';
import { AccountSwitcher } from './AccountSwitcher';
import { pathFor, isPlainLeftClick } from '../routing/paths';
import { NARROW_QUERY, useMediaQuery } from './useMediaQuery';

export type AppPage = 'machines' | 'organization' | 'api-keys' | 'downloads' | 'branding' | 'settings' | 'team' | 'account-settings';

interface Props {
  page: AppPage;
  onNavigate: (page: AppPage) => void;
  contextPanel?: ReactNode;
  children: ReactNode;
}

const NAV: { page: AppPage; icon: string; labelKey: string }[] = [
  { page: 'machines',      icon: '💻', labelKey: 'nav:machines' },
  { page: 'organization',  icon: '🏢', labelKey: 'nav:organization' },
  { page: 'api-keys',      icon: '🔑', labelKey: 'nav:apiKeys' },
  { page: 'downloads',     icon: '📦', labelKey: 'nav:downloads' },
];

const ADMIN: { page: AppPage; icon: string; labelKey: string }[] = [
  { page: 'branding', icon: '🎨', labelKey: 'nav:branding' },
  { page: 'team',     icon: '👥', labelKey: 'nav:team' },
  // Account-wide settings; personal ones are under the user's name.
  { page: 'account-settings', icon: '⚙️', labelKey: 'nav:accountSettings' },
];

const menuItemStyle = {
  width: '100%', textAlign: 'left' as const, padding: '8px 14px', border: 'none', background: 'none',
  cursor: 'pointer', fontSize: 13, font: 'inherit',
};

function HamburgerIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
      <path d="M2.5 4.5h13M2.5 9h13M2.5 13.5h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function AppShell({ page, onNavigate, contextPanel, children }: Props) {
  const { t } = useTranslation('nav');
  const { user, logout, role } = useAuth();
  const isAdmin = role === 'admin';
  const branding = useBrandingContext();
  const { brand_name } = branding;
  // The override logo, else the active theme's, else null for the built-in mark.
  const logo_data_url = brandLogo(branding);
  // True when we fall back to the PeerDesk mark. It carries its own colour and
  // glow, so the accent tile behind it is dropped; an uploaded logo or the
  // emoji fallback still gets the tile as a backdrop.
  const ownMark = !logo_data_url && (!brand_name || brand_name === 'PeerDesk');
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar-collapsed') === 'true');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Set when the menu was opened from the keyboard, so focus moves into it.
  const focusMenuOnOpen = useRef<'first' | 'last' | null>(null);
  const menuId = useId();

  // Narrow screens: the sidebar is an off-canvas drawer behind a menu button,
  // and the context panel folds above the content instead of taking a column.
  const isNarrow = useMediaQuery(NARROW_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  // Leaving the narrow layout drops the drawer, so it cannot reappear stale.
  if (!isNarrow && drawerOpen) setDrawerOpen(false);
  const drawerShown = isNarrow && drawerOpen;
  // The drawer always shows labels; the collapsed rail is a wide-screen thing.
  const railCollapsed = collapsed && !isNarrow;
  const sidebarId = useId();
  const panelId = useId();
  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);

  useEffect(() => { localStorage.setItem('sidebar-collapsed', String(collapsed)); }, [collapsed]);

  // The account menu closes on a click outside it and on Escape.
  useEffect(() => {
    if (!dropdownOpen) return;
    const onDown = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) setDropdownOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDropdownOpen(false);
      avatarRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [dropdownOpen]);

  useEffect(() => {
    if (!dropdownOpen || !focusMenuOnOpen.current) return;
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (items && items.length) (focusMenuOnOpen.current === 'first' ? items[0] : items[items.length - 1]).focus();
    focusMenuOnOpen.current = null;
  }, [dropdownOpen]);

  // The drawer takes focus when it opens and gives it back on Escape. While
  // the account menu is open, Escape belongs to the menu.
  useEffect(() => {
    if (!drawerShown) return;
    sidebarRef.current?.querySelector<HTMLElement>('nav a')?.focus();
  }, [drawerShown]);

  useEffect(() => {
    if (!drawerShown || dropdownOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setDrawerOpen(false);
      hamburgerRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerShown, dropdownOpen]);

  const navigate = (p: AppPage) => {
    setDrawerOpen(false);
    onNavigate(p);
  };

  const onAvatarKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    focusMenuOnOpen.current = e.key === 'ArrowDown' ? 'first' : 'last';
    if (dropdownOpen) {
      // Already open: the effect will not re-run, so move focus here.
      const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
      if (items && items.length) (e.key === 'ArrowDown' ? items[0] : items[items.length - 1]).focus();
      focusMenuOnOpen.current = null;
    } else {
      setDropdownOpen(true);
    }
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    if (e.key === 'ArrowDown') next = items[(i + 1) % items.length];
    else if (e.key === 'ArrowUp') next = items[(i - 1 + items.length) % items.length];
    else if (e.key === 'Home') next = items[0];
    else if (e.key === 'End') next = items[items.length - 1];
    else if (e.key === 'Tab') { setDropdownOpen(false); return; }
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  const navItem = (p: AppPage, icon: string, label: string) => {
    const active = page === p;
    return (
      <a
        key={p}
        href={pathFor(p)}
        aria-current={active ? 'page' : undefined}
        onClick={(e) => {
          if (!isPlainLeftClick(e)) return;   // let the browser open a new tab
          e.preventDefault();
          navigate(p);
        }}
        style={{
          textDecoration: 'none',
          display: 'flex', alignItems: 'center', gap: 12,
          padding: '10px 12px', borderRadius: 10, cursor: 'pointer',
          position: 'relative', overflow: 'hidden',
          background: active ? 'var(--bg-active)' : 'transparent',
          transition: 'background 0.18s',
        }}
        onMouseEnter={e => { if (!active) (e.currentTarget as HTMLAnchorElement).style.background = 'var(--bg-hover)'; }}
        onMouseLeave={e => { if (!active) (e.currentTarget as HTMLAnchorElement).style.background = 'transparent'; }}
      >
        <div style={{
          position: 'absolute', left: 0, top: '22%', bottom: '22%', width: 3,
          borderRadius: '0 3px 3px 0',
          background: 'linear-gradient(180deg, var(--accent), var(--accent-2))',
          opacity: active ? 1 : 0, transition: 'opacity 0.18s',
        }} />
        <span aria-hidden style={{ fontSize: 17, width: 22, textAlign: 'center', flexShrink: 0 }}>{icon}</span>
        <span style={{
          fontSize: 13, fontWeight: 500, whiteSpace: 'nowrap',
          color: active ? 'var(--text-1)' : 'var(--text-2)',
          opacity: railCollapsed ? 0 : 1,
          transform: railCollapsed ? 'translateX(-8px)' : 'translateX(0)',
          transition: 'opacity 0.2s, transform 0.3s, color 0.18s',
        }}>{label}</span>
      </a>
    );
  };

  const brandText = (size: number) => (
    <span style={{
      fontSize: size, fontWeight: 700, letterSpacing: -0.3, whiteSpace: 'nowrap',
      background: 'linear-gradient(90deg, var(--accent), var(--accent-2))',
      WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent',
      opacity: railCollapsed ? 0 : 1,
      transform: railCollapsed ? 'translateX(-12px)' : 'translateX(0)',
      transition: 'opacity 0.2s, transform 0.3s',
    }}>{brand_name || 'PeerDesk'}</span>
  );

  // Wide: an in-flow column that can collapse to a rail. Narrow: a fixed
  // drawer off the left edge, hidden (and so out of the tab order) until the
  // menu button opens it.
  const sidebarWrapStyle: CSSProperties = isNarrow
    ? {
        position: 'fixed', top: 0, bottom: 0, left: 0, zIndex: 60,
        width: 260, maxWidth: '85vw',
        transform: drawerShown ? 'translateX(0)' : 'translateX(-100%)',
        visibility: drawerShown ? 'visible' : 'hidden',
        transition: 'transform 0.25s ease, visibility 0.25s',
      }
    : { width: collapsed ? 64 : 220, flexShrink: 0, position: 'relative', transition: 'width 0.35s cubic-bezier(0.4,0,0.2,1)' };

  return (
    <div style={{ display: 'flex', flexDirection: isNarrow ? 'column' : 'row', height: '100vh', overflow: 'hidden' }}>
      {isNarrow && (
        <div data-testid="shell-topbar" style={{
          display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', minHeight: 52,
          boxSizing: 'border-box', flexShrink: 0,
          background: 'var(--chrome-bg)', backdropFilter: 'var(--chrome-blur)', WebkitBackdropFilter: 'var(--chrome-blur)',
          borderBottom: '1px solid var(--border-dim)',
        }}>
          <button
            ref={hamburgerRef}
            type="button"
            aria-label={t('nav:menu')}
            aria-expanded={drawerShown}
            aria-controls={sidebarId}
            onClick={() => setDrawerOpen(o => !o)}
            style={{
              width: 40, height: 40, borderRadius: 10, display: 'grid', placeItems: 'center',
              background: 'transparent', border: '1px solid var(--border-dim)', color: 'var(--text-1)', cursor: 'pointer',
            }}
          ><HamburgerIcon /></button>
          {brandText(16)}
        </div>
      )}

      {drawerShown && (
        <div data-testid="drawer-scrim" aria-hidden onClick={() => setDrawerOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 55, background: 'rgb(0 0 0 / 0.45)' }} />
      )}

      {/* Sidebar wrapper — overflow:visible so toggle isn't clipped */}
      <div id={sidebarId} ref={sidebarRef} data-testid="sidebar" data-open={isNarrow ? String(drawerShown) : undefined} style={sidebarWrapStyle}>
        {/* Toggle button outside overflow:hidden */}
        {!isNarrow && (
          <button onClick={() => setCollapsed(c => !c)} title={collapsed ? t('nav:expandSidebar') : t('nav:collapseSidebar')} aria-label={collapsed ? t('nav:expandSidebar') : t('nav:collapseSidebar')} style={{
            position: 'absolute', top: 19, right: -13, zIndex: 30,
            width: 26, height: 26, borderRadius: '50%',
            background: 'var(--bg-surface)', border: '1px solid var(--border)',
            color: 'var(--accent)', fontSize: 9, cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            transition: 'all 0.2s',
          }}>{collapsed ? '▶' : '◀'}</button>
        )}
        {/* Inner sidebar with overflow:hidden to clip labels */}
        <div style={{
          width: '100%', height: '100%',
          // The drawer floats over the page, so it needs an opaque fill; the
          // translucent chrome would let the content show through it.
          background: isNarrow ? 'var(--bg-sidebar)' : 'var(--chrome-bg)',
          backdropFilter: 'var(--chrome-blur)', WebkitBackdropFilter: 'var(--chrome-blur)',
          borderRight: '1px solid var(--border-dim)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          boxShadow: '4px 0 24px rgb(0 0 0 / 0.2)',
        }}>

        {/* Logo */}
        <div style={{ padding: '18px 16px', display: 'flex', alignItems: 'center', gap: 12, borderBottom: '1px solid var(--border-dim)', minHeight: 64 }}>
          <div style={{
            width: 34, height: 34, flexShrink: 0, borderRadius: 10,
            background: ownMark ? 'none' : 'linear-gradient(135deg, var(--accent), var(--accent-2))',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: 16, boxShadow: ownMark ? 'none' : '0 0 22px var(--green-glow)',
          }}>
            {/* Same rule as the login screen: our mark only stands in for an
                un-branded deployment, never above someone else's name. */}
            {logo_data_url
              ? <img src={logo_data_url} alt={brand_name} style={{ width: 22, height: 22, objectFit: 'contain', borderRadius: 4 }} />
              : ownMark
                ? <img src="/peerdesk-icon-64x64.png" alt="PeerDesk" style={{ width: 34, height: 34, objectFit: 'contain' }} />
                : '🖥'}
          </div>
          {brandText(16)}
        </div>

        {/* Account switcher — only rendered above one membership */}
        <div style={{ padding: '10px 8px 0' }}>
          <AccountSwitcher />
        </div>

        {/* Nav */}
        <nav style={{ flex: 1, padding: '12px 8px', display: 'flex', flexDirection: 'column', gap: 1, overflowY: 'auto' }}>
          {NAV.map(n => navItem(n.page, n.icon, t(n.labelKey)))}
          {isAdmin && <div style={{ height: 1, background: 'var(--border-dim)', margin: '8px 0' }} />}
          {isAdmin && ADMIN.map(n => navItem(n.page, n.icon, t(n.labelKey)))}
        </nav>

        {/* Avatar */}
        <div style={{ padding: '10px 8px', borderTop: '1px solid var(--border-dim)' }}>
          <div ref={dropdownRef} style={{ position: 'relative' }}>
            <button
              ref={avatarRef}
              type="button"
              aria-haspopup="menu"
              aria-expanded={dropdownOpen}
              aria-controls={dropdownOpen ? menuId : undefined}
              onClick={() => setDropdownOpen(o => !o)}
              onKeyDown={onAvatarKeyDown}
              style={{
                width: '100%', textAlign: 'left', font: 'inherit', color: 'inherit',
                background: 'transparent', border: 'none',
                display: 'flex', alignItems: 'center', gap: 10, overflow: 'hidden', whiteSpace: 'nowrap',
                padding: '8px 12px', borderRadius: 10, cursor: 'pointer', transition: 'background 0.18s',
              }}
              onMouseEnter={e => (e.currentTarget as HTMLButtonElement).style.background = 'var(--bg-hover)'}
              onMouseLeave={e => (e.currentTarget as HTMLButtonElement).style.background = 'transparent'}
            >
              <div aria-hidden style={{
                width: 32, height: 32, borderRadius: '50%', flexShrink: 0,
                background: 'linear-gradient(135deg, var(--accent), var(--accent-2))',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontWeight: 700, fontSize: 13, color: 'var(--accent-ink)',
                boxShadow: '0 0 12px var(--green-glow)',
              }}>{user?.name?.[0]?.toUpperCase() ?? 'U'}</div>
              <div style={{ opacity: railCollapsed ? 0 : 1, transform: railCollapsed ? 'translateX(-8px)' : 'translateX(0)', transition: 'opacity 0.2s, transform 0.3s' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-1)' }}>{user?.name}</div>
                <div style={{ fontSize: 10, color: 'var(--text-3)' }}>{user?.email}</div>
              </div>
            </button>
            {dropdownOpen && (
              <div
                id={menuId}
                ref={menuRef}
                role="menu"
                aria-label={t('nav:accountMenu')}
                onKeyDown={onMenuKeyDown}
                style={{
                  position: 'absolute', bottom: 44, left: railCollapsed ? 48 : 12,
                  background: 'var(--bg-surface)', border: '1px solid var(--border)',
                  borderRadius: 10, minWidth: 160, boxShadow: 'var(--surface-shadow)',
                  zIndex: 100, animation: 'slide-in 0.15s ease',
                }}
              >
                <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-dim)' }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{user?.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>{user?.email}</div>
                </div>
                <button role="menuitem" tabIndex={-1} onClick={() => { setDropdownOpen(false); navigate('settings'); }}
                  style={{ ...menuItemStyle, color: 'var(--text-2)' }}>⚙️ {t('nav:mySettings')}</button>
                <button role="menuitem" tabIndex={-1} onClick={logout}
                  style={{ ...menuItemStyle, color: 'var(--red)', borderTop: '1px solid var(--border-dim)' }}>{t('dashboard:logout')}</button>
              </div>
            )}
          </div>
        </div>
        </div>{/* end inner sidebar */}
      </div>{/* end sidebar wrapper */}

      {/* Context panel: a column beside the content when wide, a fold-out
          section above it when narrow. Hidden rather than unmounted when
          folded, so the tree keeps what it has loaded and expanded. */}
      {contextPanel && !isNarrow && (
        <div style={{ width: 210, flexShrink: 0, background: 'var(--bg-surface)', borderRight: '1px solid var(--border-dim)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {contextPanel}
        </div>
      )}
      {contextPanel && isNarrow && (
        <div style={{ flexShrink: 0, background: 'var(--bg-surface)', borderBottom: '1px solid var(--border-dim)' }}>
          <button
            type="button"
            aria-expanded={panelOpen}
            aria-controls={panelId}
            onClick={() => setPanelOpen(o => !o)}
            style={{
              width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer',
              font: 'inherit', fontSize: 13, fontWeight: 600, color: 'var(--text-1)',
            }}
          >
            {t('nav:contextPanel')}
            <span aria-hidden style={{ fontSize: 10, color: 'var(--text-3)' }}>{panelOpen ? '▲' : '▼'}</span>
          </button>
          <div id={panelId} data-testid="context-panel" style={{
            display: panelOpen ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden',
            height: '45vh', borderTop: '1px solid var(--border-dim)',
          }}>
            {contextPanel}
          </div>
        </div>
      )}

      {/* Main */}
      <div style={{ flex: 1, overflow: 'auto', minWidth: 0, minHeight: 0 }}>
        <ThemeOffBanner />
        {children}
      </div>
    </div>
  );
}
