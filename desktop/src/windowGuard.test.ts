// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { guardWindow } from './windowGuard';
import { lastAccess, rememberAccess } from './host/lastAccess';

describe('guardWindow', () => {
  guardWindow();
  beforeEach(() => { document.body.innerHTML = '<button>b</button><input>'; });
  const fire = (on: string, e: Event) => { document.querySelector(on)!.dispatchEvent(e); return e.defaultPrevented; };
  const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true });

  it('stops a reload, and still lets the key through to whoever listens', () => {
    let heard = 0;
    document.querySelector('button')!.addEventListener('keydown', () => { heard++; });
    expect(fire('button', key({ key: 'F5' }))).toBe(true);
    expect(fire('button', key({ key: 'R', ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(fire('button', key({ key: 'r' }))).toBe(false);
    expect(heard).toBe(3);
  });

  it('keeps the right-click menu where there is text to paste into', () => {
    const menu = () => new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    expect(fire('button', menu())).toBe(true);
    expect(fire('input', menu())).toBe(false);
  });
});

describe('the access the tray goes back to', () => {
  it('is what was last chosen, and never more than that', () => {
    localStorage.clear();
    expect(lastAccess()).toBe('view_only');
    rememberAccess('full');
    rememberAccess('no_incoming');
    expect(lastAccess()).toBe('full');
    rememberAccess('view_only');
    expect(lastAccess()).toBe('view_only');
  });
});
