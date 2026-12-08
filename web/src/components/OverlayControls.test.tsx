// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { OverlayControls } from './OverlayControls';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(ui: React.ReactNode) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(ui); });
}

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
});

// The file-transfer button has no `title` — it renders its label as text via
// `t('viewer:controls.files')`, which the mocked `t` above returns verbatim.
const filesButton = () =>
  Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes('viewer:controls.files')) ?? null;

const byLabel = (key: string) =>
  Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes(key)) ?? null;
const ctrlAltDelButton = () => byLabel('viewer:controls.ctrlAltDel');
const viewOnlyButton = () => byLabel('viewer:controls.viewOnly');
const inputDeniedBadge = () =>
  Array.from(document.querySelectorAll('div')).find(d => d.textContent?.trim() === '🔒 viewer:controls.inputDisabled') ?? null;

// OverlayControls starts collapsed (only the drag handle, open, fullscreen
// and disconnect icons render); the file-transfer button only exists in the
// expanded panel, so every test must open it first.
function openPanel() {
  const openBtn = document.querySelector<HTMLButtonElement>('button[title="viewer:controls.open"]');
  act(() => { openBtn!.click(); });
}

function props(overrides: Partial<React.ComponentProps<typeof OverlayControls>> = {}) {
  return {
    peerId: '123456789',
    latencyMs: 10,
    fps: 30,
    isViewOnly: false,
    videoRef: { current: null },
    fullscreenTargetRef: { current: null },
    onDisconnect: () => {},
    onCtrlAltDel: () => {},
    onToggleViewOnly: () => {},
    onFileTransfer: () => {},
    onQualityChange: () => {},
    showStats: false,
    onToggleStats: () => {},
    showCursor: true,
    onToggleCursor: () => {},
    displays: [],
    currentDisplay: 0,
    onDisplayChange: () => {},
    ...overrides,
  };
}

const shell = () => document.querySelector<HTMLElement>('[data-testid="viewer-controls"]')!;

describe('OverlayControls position', () => {
  it('defaults to the left edge, where the controls always were', () => {
    render(<OverlayControls {...props()} />);
    expect(shell().dataset.position).toBe('left');
    expect(shell().dataset.orientation).toBe('vertical');
    expect(shell().style.left).toBe('8px');
    expect(shell().style.top).toBe('8px');
    expect(shell().style.right).toBe('');
    expect(shell().style.flexDirection).toBe('column');
  });

  it.each([
    ['left', 'vertical', 'column'],
    ['right', 'vertical', 'column'],
    ['top', 'horizontal', 'row'],
    ['bottom', 'horizontal', 'row'],
  ] as const)('docks to the %s edge as a %s bar, collapsed and open', (position, orientation, direction) => {
    render(<OverlayControls {...props({ position })} />);
    for (const collapsed of ['true', 'false']) {
      if (collapsed === 'false') openPanel();
      const el = shell();
      expect(el.dataset.collapsed).toBe(collapsed);
      expect(el.dataset.position).toBe(position);
      expect(el.dataset.orientation).toBe(orientation);
      expect(el.style.flexDirection).toBe(direction);
      // Inset from the edge it docks to, never flush with the remote screen.
      expect(el.style.getPropertyValue(position)).toBe('8px');
    }
  });

  it('keeps a right-hand bar off the left edge', () => {
    render(<OverlayControls {...props({ position: 'right' })} />);
    expect(shell().style.right).toBe('8px');
    expect(shell().style.left).toBe('');
  });

  it('centres a top or bottom bar and lets it wrap rather than overflow', () => {
    render(<OverlayControls {...props({ position: 'bottom' })} />);
    openPanel();
    const el = shell();
    expect(el.style.bottom).toBe('8px');
    expect(el.style.top).toBe('');
    expect(el.style.marginLeft).toBe('auto');
    expect(el.style.marginRight).toBe('auto');
    expect(el.style.flexWrap).toBe('wrap');
    expect(el.style.maxWidth).toBe('calc(100% - 16px)');
  });

  it('caps a side panel at the session height so a short window scrolls it', () => {
    render(<OverlayControls {...props({ position: 'left' })} />);
    openPanel();
    expect(shell().style.maxHeight).toBe('calc(100% - 16px)');
    expect(shell().style.overflowY).toBe('auto');
  });

  it('opens the quality menu away from the bottom edge', () => {
    render(<OverlayControls {...props({ position: 'bottom' })} />);
    openPanel();
    const menu = document.querySelector<HTMLElement>('[data-role="quality-menu"]')!;
    expect(menu.style.bottom).toBe('110%');
    expect(menu.style.top).toBe('');
  });

  it('opens the quality menu below a top bar', () => {
    render(<OverlayControls {...props({ position: 'top' })} />);
    openPanel();
    const menu = document.querySelector<HTMLElement>('[data-role="quality-menu"]')!;
    expect(menu.style.top).toBe('110%');
  });

  it('unfolds the quality menu in place in a side panel, so its scrolling cannot clip it', () => {
    render(<OverlayControls {...props({ position: 'right' })} />);
    openPanel();
    const menu = document.querySelector<HTMLElement>('[data-role="quality-menu"]')!;
    expect(menu.style.position).toBe('');
  });

  it('collapses back to the pill on the same edge', () => {
    render(<OverlayControls {...props({ position: 'top' })} />);
    openPanel();
    const collapse = document.querySelector<HTMLButtonElement>('button[title="viewer:controls.collapse"]')!;
    act(() => { collapse.click(); });
    expect(shell().dataset.collapsed).toBe('true');
    expect(shell().dataset.position).toBe('top');
  });

  it.each([
    ['top', 'left', 'clientX'],
    ['right', 'top', 'clientY'],
  ] as const)('drags a %s bar along its edge (%s)', (position, axis, coord) => {
    render(<OverlayControls {...props({ position })} />);
    const handle = document.querySelector<HTMLElement>('[data-role="drag-handle"]')!;
    const pointer = (type: string, at: number) =>
      new PointerEvent(type, { bubbles: true, pointerId: 1, [coord]: at });
    act(() => { handle.dispatchEvent(pointer('pointerdown', 100)); });
    act(() => { handle.dispatchEvent(pointer('pointermove', 160)); });
    act(() => { handle.dispatchEvent(pointer('pointerup', 160)); });
    // happy-dom lays nothing out, so the drag starts from offset 0 and is
    // clamped to the 8px inset: 0 + 60 = 60.
    expect(shell().style.getPropertyValue(axis)).toBe('60px');
    // The docked edge itself does not move.
    expect(shell().style.getPropertyValue(position)).toBe('8px');
  });

  it('moves to the new edge when the setting changes mid-session', () => {
    render(<OverlayControls {...props({ position: 'left' })} />);
    act(() => { root!.render(<OverlayControls {...props({ position: 'bottom' })} />); });
    expect(shell().dataset.position).toBe('bottom');
    expect(shell().style.bottom).toBe('8px');
    expect(shell().style.left).not.toBe('8px');
  });
});

describe('OverlayControls capability gating', () => {
  it('offers file transfer when the host permits it', () => {
    render(<OverlayControls {...props({ canFileTransfer: true })} />);
    openPanel();
    expect(filesButton()).not.toBeNull();
  });

  it('does not offer file transfer when the host denies it', () => {
    render(<OverlayControls {...props({ canFileTransfer: false })} />);
    openPanel();
    expect(filesButton()).toBeNull();
  });

  it('offers file transfer when the host said nothing', () => {
    // An agent older than this feature sends no `capabilities` message. It
    // still permits everything, so the viewer must not hide a control merely
    // because it was never told about it.
    render(<OverlayControls {...props({ canFileTransfer: undefined })} />);
    openPanel();
    expect(filesButton()).not.toBeNull();
  });

  it('offers Ctrl+Alt+Del and the view-only toggle when input is permitted', () => {
    render(<OverlayControls {...props({ canInput: true })} />);
    openPanel();
    expect(ctrlAltDelButton()).not.toBeNull();
    expect(viewOnlyButton()).not.toBeNull();
    expect(inputDeniedBadge()).toBeNull();
  });

  it('hides the controls that need input, and says why, when the host denies it', () => {
    // Ctrl+Alt+Del sends six key events the agent throws away, and the
    // view-only toggle claims to control something the host has already
    // decided. Neither is honest with input denied.
    render(<OverlayControls {...props({ canInput: false })} />);
    openPanel();
    expect(ctrlAltDelButton()).toBeNull();
    expect(viewOnlyButton()).toBeNull();
    expect(inputDeniedBadge()).not.toBeNull();
  });

  it('offers them when the host said nothing', () => {
    // An agent older than this feature sends no `capabilities` message and
    // still injects input. Silence is not denial.
    render(<OverlayControls {...props({ canInput: undefined })} />);
    openPanel();
    expect(ctrlAltDelButton()).not.toBeNull();
    expect(viewOnlyButton()).not.toBeNull();
    expect(inputDeniedBadge()).toBeNull();
  });
});

describe('OverlayControls clipboard', () => {
  const clipboardButton = () => document.querySelector<HTMLButtonElement>('[data-role="clipboard-button"]');
  const pendingPill = () => document.querySelector<HTMLButtonElement>('[data-role="clipboard-pending-pill"]');

  it('offers the clipboard panel when the host announced clipboard sync', () => {
    const onClipboard = vi.fn();
    render(<OverlayControls {...props({ canClipboard: true, onClipboard })} />);
    openPanel();
    act(() => { clipboardButton()!.click(); });
    expect(onClipboard).toHaveBeenCalledTimes(1);
  });

  it('hides it when the host denied it -- and when an older host said nothing', () => {
    // Unlike file transfer, silence is not permission: agents older than
    // clipboard sync accepted the channel and dropped what arrived on it.
    for (const canClipboard of [false, undefined]) {
      render(<OverlayControls {...props({ canClipboard, onClipboard: () => {} })} />);
      openPanel();
      expect(clipboardButton()).toBeNull();
      act(() => { root?.unmount(); });
      document.body.innerHTML = '';
    }
  });

  it('surfaces waiting host text on the collapsed pill', () => {
    const onClipboard = vi.fn();
    render(<OverlayControls {...props({ canClipboard: true, onClipboard, clipboardPending: true })} />);
    act(() => { pendingPill()!.click(); });
    expect(onClipboard).toHaveBeenCalled();
    act(() => { root!.render(<OverlayControls {...props({ canClipboard: true, onClipboard, clipboardPending: false })} />); });
    expect(pendingPill()).toBeNull();
  });

  it('marks the panel button while host text waits', () => {
    render(<OverlayControls {...props({ canClipboard: true, onClipboard: () => {}, clipboardPending: true })} />);
    openPanel();
    expect(clipboardButton()!.title).toBe('viewer:clipboard.pendingTitle');
  });
});

describe('OverlayControls audio', () => {
  const audioButton = () => document.querySelector<HTMLButtonElement>('[data-role="audio-button"]');
  const audioPill = () => document.querySelector<HTMLButtonElement>('[data-role="audio-pill"]');

  it('offers the mute control when the host announced audio, collapsed and expanded', () => {
    const onToggleAudio = vi.fn();
    render(<OverlayControls {...props({ canAudio: true, onToggleAudio })} />);
    act(() => { audioPill()!.click(); });
    openPanel();
    act(() => { audioButton()!.click(); });
    expect(onToggleAudio).toHaveBeenCalledTimes(2);
  });

  it('hides it when the host denied audio -- and when an older host said nothing', () => {
    for (const canAudio of [false, undefined]) {
      render(<OverlayControls {...props({ canAudio, onToggleAudio: () => {} })} />);
      expect(audioPill()).toBeNull();
      openPanel();
      expect(audioButton()).toBeNull();
      act(() => { root?.unmount(); });
      document.body.innerHTML = '';
    }
  });

  it('says what a click will do', () => {
    render(<OverlayControls {...props({ canAudio: true, onToggleAudio: () => {}, audioMuted: false })} />);
    openPanel();
    expect(audioButton()!.textContent).toContain('viewer:audio.mute');
    expect(audioButton()!.textContent).toContain('🔊');
    expect(audioButton()!.title).toBe('viewer:audio.muteTitle');
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('false');
    act(() => { root!.render(<OverlayControls {...props({ canAudio: true, onToggleAudio: () => {}, audioMuted: true })} />); });
    expect(audioButton()!.textContent).toContain('viewer:audio.unmute');
    expect(audioButton()!.textContent).toContain('🔇');
    expect(audioButton()!.title).toBe('viewer:audio.unmuteTitle');
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('true');
  });

  it('explains sound the browser is holding until a click', () => {
    render(<OverlayControls {...props({ canAudio: true, onToggleAudio: () => {}, audioMuted: true, audioBlocked: true })} />);
    expect(audioPill()!.title).toBe('viewer:audio.blockedTitle');
    openPanel();
    expect(audioButton()!.title).toBe('viewer:audio.blockedTitle');
    expect(audioButton()!.textContent).toContain('viewer:audio.unmute');
  });
});

describe('OverlayControls accessibility and theming', () => {
  const shell = () => document.querySelector<HTMLElement>('[data-testid="viewer-controls"]')!;

  it('names the icon-only buttons on the collapsed pill', () => {
    render(<OverlayControls {...props()} />);
    for (const key of ['viewer:controls.open', 'viewer:controls.fullscreen', 'viewer:controls.disconnect']) {
      expect(document.querySelector(`button[aria-label="${key}"]`), key).not.toBeNull();
    }
  });

  it('names the icon-only header buttons of the open panel', () => {
    render(<OverlayControls {...props()} />);
    openPanel();
    for (const key of ['viewer:controls.collapse', 'viewer:controls.fullscreen', 'viewer:controls.disconnect']) {
      expect(document.querySelector(`button[aria-label="${key}"]`), key).not.toBeNull();
    }
  });

  it('marks the stats, cursor and view-only toggles as pressed or not', () => {
    render(<OverlayControls {...props({ showStats: true, showCursor: false, isViewOnly: true })} />);
    openPanel();
    expect(byLabel('viewer:controls.stats')!.getAttribute('aria-pressed')).toBe('true');
    expect(byLabel('viewer:controls.cursor')!.getAttribute('aria-pressed')).toBe('false');
    expect(byLabel('viewer:controls.viewOnlyOn')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the peer ID grouped in threes', () => {
    render(<OverlayControls {...props()} />);
    openPanel();
    expect(shell().textContent).toContain('123·456·789');
  });

  it('lists the shared actions in the order the desktop toolbar uses', () => {
    render(<OverlayControls {...props({ canFileTransfer: true, canClipboard: true, onClipboard: () => {}, canAudio: true, onToggleAudio: () => {} })} />);
    openPanel();
    const labels = Array.from(document.querySelectorAll('button')).map(b => b.textContent ?? '');
    const at = (key: string) => labels.findIndex(l => l.includes(key));
    const order = ['viewer:controls.stats', 'viewer:controls.cursor', 'viewer:controls.quality',
      'viewer:controls.files', 'viewer:clipboard.button', 'viewer:audio.mute'].map(at);
    expect(order.every(i => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('paints the shell from theme tokens, not a fixed dark palette', () => {
    render(<OverlayControls {...props()} />);
    expect(shell().style.background).toBe('var(--bg-surface)');
    const css = shell().getAttribute('style') ?? '';
    expect(css).not.toMatch(/#[0-9a-f]{3,6}\b|rgba\(10/i);
  });
});
