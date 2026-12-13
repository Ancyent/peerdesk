import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '@pd/machines';
import { useAuth } from '../auth/useAuth';

interface Props {
  onSettings: () => void;
  onOpenChange: (open: boolean) => void;
}

/** Who is signed in, with what is theirs alone: their settings and the way
 *  out. A menu as a keyboard expects one. */
export function AccountMenu({ onSettings, onOpenChange }: Props) {
  const { t } = useTranslation('nav');
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Set when opened from the keyboard, so focus moves into it.
  const focusOnOpen = useRef<'first' | 'last' | null>(null);

  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  const focusEnd = (end: 'first' | 'last') => items().at(end === 'first' ? 0 : -1)?.focus();

  useEffect(() => { onOpenChange(open); }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    if (focusOnOpen.current) focusEnd(focusOnOpen.current);
    focusOnOpen.current = null;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const end = e.key === 'ArrowDown' ? 'first' : 'last';
    if (open) focusEnd(end);
    else { focusOnOpen.current = end; setOpen(true); }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key === 'Tab') { setOpen(false); return; }
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: list[(i + 1) % list.length], ArrowUp: list[(i - 1 + list.length) % list.length],
      Home: list[0], End: list[list.length - 1],
    }[e.key];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  return (
    <div ref={boxRef} style={{ display: 'flex', flex: 1, minWidth: 0 }}>
      <button
        ref={buttonRef} type="button" data-pd-me title={user?.email}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(o => !o)} onKeyDown={onButtonKey}
      >
        <span aria-hidden>{(user?.name || user?.email)?.[0]?.toUpperCase() ?? '?'}</span>
        <span>
          <span style={{ fontWeight: 600 }}>{user?.name}</span>
          <small>{user?.email}</small>
        </span>
      </button>
      {open && (
        <div id={menuId} ref={menuRef} data-pd-me-menu role="menu" aria-label={t('nav:accountMenu')} onKeyDown={onMenuKey}>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(false); onSettings(); }}><Icon name="settings" />{t('nav:mySettings')}</button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={logout} style={{ color: 'var(--red)' }}><Icon name="signOut" />{t('nav:logout')}</button>
        </div>
      )}
    </div>
  );
}
