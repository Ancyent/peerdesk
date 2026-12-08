// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ViewerToolbar } from './ViewerToolbar';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function props(overrides: Partial<React.ComponentProps<typeof ViewerToolbar>> = {}) {
  return {
    peerId: '123456789',
    onFullscreen: () => {},
    onFiles: () => {},
    onQualityChange: () => {},
    showStats: false,
    onToggleStats: () => {},
    showCursor: true,
    onToggleCursor: () => {},
    onDisconnect: () => {},
    ...overrides,
  };
}

const filesButton = () => document.querySelector<HTMLButtonElement>('button[title="viewer:toolbar.filesTitle"]');
const inputDeniedBadge = () => document.querySelector('[title="viewer:toolbar.inputDisabledTitle"]');

describe('ViewerToolbar capability gating', () => {
  it('offers files when the host permits it', () => {
    render(<ViewerToolbar {...props({ canFileTransfer: true })} />);
    expect(filesButton()).not.toBeNull();
  });

  it('does not offer files when the host denies it', () => {
    render(<ViewerToolbar {...props({ canFileTransfer: false })} />);
    expect(filesButton()).toBeNull();
  });

  it('offers files when the host said nothing', () => {
    // An agent older than this feature sends no `capabilities` message. It
    // still permits everything, so the viewer must not hide a control merely
    // because it was never told about it.
    render(<ViewerToolbar {...props({ canFileTransfer: undefined })} />);
    expect(filesButton()).not.toBeNull();
  });

  it('says so when the host has input disabled', () => {
    // Without this the viewer looks fully interactive and every keystroke
    // vanishes at the agent with no explanation.
    render(<ViewerToolbar {...props({ canInput: false })} />);
    expect(inputDeniedBadge()).not.toBeNull();
  });

  it('says nothing when the host permits input', () => {
    render(<ViewerToolbar {...props({ canInput: true })} />);
    expect(inputDeniedBadge()).toBeNull();
  });

  it('says nothing when the host said nothing', () => {
    // An agent older than this feature sends no `capabilities` message and
    // still injects input. Silence is not denial.
    render(<ViewerToolbar {...props({ canInput: undefined })} />);
    expect(inputDeniedBadge()).toBeNull();
  });
});

const bar = () => document.querySelector<HTMLElement>('[data-testid="viewer-toolbar"]')!;
const qualityMenu = () => document.querySelector<HTMLElement>('[data-role="quality-menu"]')!;

describe('ViewerToolbar position', () => {
  it('is a labelled strip across the top by default, where it always was', () => {
    render(<ViewerToolbar {...props()} />);
    expect(bar().dataset.position).toBe('top');
    expect(bar().dataset.orientation).toBe('horizontal');
    expect(bar().style.flexDirection).toBe('row');
    expect(bar().style.borderBottom).toContain('var(--border-dim)');
    expect(filesButton()!.textContent).toContain('viewer:toolbar.files');
  });

  it.each([
    ['top', 'horizontal', 'row', 'borderBottom'],
    ['bottom', 'horizontal', 'row', 'borderTop'],
    ['left', 'vertical', 'column', 'borderRight'],
    ['right', 'vertical', 'column', 'borderLeft'],
  ] as const)('docks to the %s as a %s bar facing the remote screen', (position, orientation, direction, border) => {
    render(<ViewerToolbar {...props({ position })} />);
    expect(bar().dataset.position).toBe(position);
    expect(bar().dataset.orientation).toBe(orientation);
    expect(bar().style.flexDirection).toBe(direction);
    expect(bar().style[border]).toContain('var(--border-dim)');
  });

  it('wraps a top or bottom strip instead of overflowing a narrow window', () => {
    render(<ViewerToolbar {...props({ position: 'bottom' })} />);
    expect(bar().style.flexWrap).toBe('wrap');
  });

  it('shows icon buttons down a side, still named for screen readers', () => {
    render(<ViewerToolbar {...props({ position: 'left' })} />);
    expect(bar().style.width).toBe('44px');
    const files = filesButton()!;
    expect(files.textContent).toBe('📁');
    expect(files.getAttribute('aria-label')).toBe('viewer:toolbar.files');
    const disconnect = document.querySelector<HTMLButtonElement>('button[aria-label="viewer:toolbar.disconnect"]');
    expect(disconnect).not.toBeNull();
  });

  it('keeps the input-disabled notice in a side bar', () => {
    render(<ViewerToolbar {...props({ position: 'right', canInput: false })} />);
    expect(inputDeniedBadge()).not.toBeNull();
    expect(inputDeniedBadge()!.getAttribute('aria-label')).toBe('viewer:toolbar.inputDisabled');
  });

  it.each([
    ['top', 'top'],
    ['bottom', 'bottom'],
    ['left', 'left'],
    ['right', 'right'],
  ] as const)('opens the quality menu away from the %s edge', (position, prop) => {
    render(<ViewerToolbar {...props({ position })} />);
    expect(qualityMenu().style[prop]).toBe('110%');
  });

  it('offers to leave fullscreen while the session is fullscreen', () => {
    render(<ViewerToolbar {...props({ isFullscreen: true })} />);
    expect(document.querySelector('button[title="viewer:toolbar.exitFullscreen"]')).not.toBeNull();
    expect(document.querySelector('button[title="viewer:toolbar.fullscreen"]')).toBeNull();
  });
});

describe('ViewerToolbar clipboard', () => {
  const clipboardButton = () => document.querySelector<HTMLButtonElement>('[data-role="clipboard-button"]');

  it('offers the clipboard when the host announced clipboard sync', () => {
    const onClipboard = vi.fn();
    render(<ViewerToolbar {...props({ canClipboard: true, onClipboard })} />);
    act(() => { clipboardButton()!.click(); });
    expect(onClipboard).toHaveBeenCalledTimes(1);
    expect(clipboardButton()!.title).toBe('viewer:clipboard.buttonTitle');
  });

  it('hides it when the host denied it, and when an older host said nothing', () => {
    render(<ViewerToolbar {...props({ canClipboard: false, onClipboard: () => {} })} />);
    expect(clipboardButton()).toBeNull();
    act(() => { root!.render(<ViewerToolbar {...props({ onClipboard: () => {} })} />); });
    expect(clipboardButton()).toBeNull();
  });

  it('marks host text that is waiting to be copied here', () => {
    render(<ViewerToolbar {...props({ canClipboard: true, onClipboard: () => {}, clipboardPending: true })} />);
    expect(clipboardButton()!.title).toBe('viewer:clipboard.pendingTitle');
    expect(document.querySelector('[data-role="clipboard-pending-dot"]')).not.toBeNull();
  });

  it('keeps an icon-only button with an accessible name down a side', () => {
    render(<ViewerToolbar {...props({ canClipboard: true, onClipboard: () => {}, position: 'left' })} />);
    expect(clipboardButton()!.getAttribute('aria-label')).toBe('viewer:clipboard.button');
  });
});

describe('ViewerToolbar audio', () => {
  const audioButton = () => document.querySelector<HTMLButtonElement>('[data-role="audio-button"]');

  it('offers the mute control only when the host announced audio', () => {
    render(<ViewerToolbar {...props({ canAudio: false, onToggleAudio: () => {} })} />);
    expect(audioButton()).toBeNull();
    act(() => { root!.render(<ViewerToolbar {...props({ onToggleAudio: () => {} })} />); });
    expect(audioButton()).toBeNull();
    act(() => { root!.render(<ViewerToolbar {...props({ canAudio: true, onToggleAudio: () => {} })} />); });
    expect(audioButton()).not.toBeNull();
  });

  it('mutes, and offers to unmute once muted', () => {
    const onToggleAudio = vi.fn();
    render(<ViewerToolbar {...props({ canAudio: true, onToggleAudio })} />);
    expect(audioButton()!.textContent).toContain('viewer:audio.mute');
    expect(audioButton()!.title).toBe('viewer:audio.muteTitle');
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('false');
    act(() => { audioButton()!.click(); });
    expect(onToggleAudio).toHaveBeenCalledTimes(1);
    act(() => { root!.render(<ViewerToolbar {...props({ canAudio: true, onToggleAudio, audioMuted: true })} />); });
    expect(audioButton()!.textContent).toContain('viewer:audio.unmute');
    expect(audioButton()!.title).toBe('viewer:audio.unmuteTitle');
    expect(audioButton()!.getAttribute('aria-pressed')).toBe('true');
  });

  it('says the sound is held until a click when the webview blocked it', () => {
    render(<ViewerToolbar {...props({ canAudio: true, onToggleAudio: () => {}, audioMuted: true, audioBlocked: true })} />);
    expect(audioButton()!.title).toBe('viewer:audio.blockedTitle');
    expect(document.querySelector('[data-role="audio-blocked-dot"]')).not.toBeNull();
  });

  it('keeps an icon-only button with an accessible name down a side', () => {
    render(<ViewerToolbar {...props({ canAudio: true, onToggleAudio: () => {}, position: 'right' })} />);
    expect(audioButton()!.getAttribute('aria-label')).toBe('viewer:audio.mute');
    expect(audioButton()!.textContent).toBe('🔊');
  });
});

describe('ViewerToolbar toggles and peer ID', () => {
  const statsButton = () => document.querySelector<HTMLButtonElement>('button[title="viewer:toolbar.statsTitle"]')!;
  const cursorButton = () => document.querySelector<HTMLButtonElement>('button[title="viewer:toolbar.cursorTitle"]')!;

  it('marks the stats and cursor toggles as pressed while they are on', () => {
    render(<ViewerToolbar {...props({ showStats: true, showCursor: true })} />);
    expect(statsButton().getAttribute('aria-pressed')).toBe('true');
    expect(cursorButton().getAttribute('aria-pressed')).toBe('true');
    expect(statsButton().style.color).toBe('var(--accent)');
  });

  it('marks them as not pressed while they are off', () => {
    render(<ViewerToolbar {...props({ showStats: false, showCursor: false })} />);
    expect(statsButton().getAttribute('aria-pressed')).toBe('false');
    expect(cursorButton().getAttribute('aria-pressed')).toBe('false');
    expect(statsButton().style.color).toBe('var(--text-2)');
  });

  it('lists the shared actions in the order the web viewer uses', () => {
    render(<ViewerToolbar {...props({ canFileTransfer: true, canClipboard: true, onClipboard: () => {}, canAudio: true, onToggleAudio: () => {} })} />);
    const labels = Array.from(document.querySelectorAll('button')).map(b => b.textContent ?? '');
    const at = (key: string) => labels.findIndex(l => l.includes(key));
    const order = ['viewer:toolbar.stats', 'viewer:toolbar.cursor', 'viewer:toolbar.quality',
      'viewer:toolbar.files', 'viewer:clipboard.button', 'viewer:audio.mute'].map(at);
    expect(order.every(i => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('shows the peer ID grouped the way the web viewer does', () => {
    render(<ViewerToolbar {...props()} />);
    expect(bar().textContent).toContain('123·456·789');
  });
});

describe('ViewerToolbar on-screen keyboard', () => {
  it('has no keyboard button unless the viewer asks for one (touch devices only)', () => {
    render(<ViewerToolbar {...props({})} />);
    expect(container!.textContent).not.toContain('viewer:toolbar.keyboard');
  });

  it('shows a keyboard toggle that reads as pressed while the keyboard is open', () => {
    const onKeyboard = vi.fn();
    render(<ViewerToolbar {...props({ onKeyboard, keyboardOpen: true })} />);
    const b = Array.from(container!.querySelectorAll('button')).find(x => x.textContent?.includes('viewer:toolbar.keyboard'))!;
    expect(b.getAttribute('aria-pressed')).toBe('true');
    act(() => { b.click(); });
    expect(onKeyboard).toHaveBeenCalledTimes(1);
  });
});
