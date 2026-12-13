// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Viewer } from './Viewer';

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

const surface = () => document.querySelector<HTMLDivElement>('div[tabindex="0"]')!;
const key = (type: string, init: KeyboardEventInit) =>
  act(() => { surface().dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })); });

function base() {
  return {
    stream: null, connected: true,
    onMouseMove: () => {}, onMouseDown: () => {}, onMouseUp: () => {}, onScroll: () => {},
  };
}

describe('Viewer paste with clipboard sync', () => {
  it('holds Ctrl+V and the keys after it until the clipboard has been sent', async () => {
    const sent: string[] = [];
    let release!: () => void;
    const onBeforePaste = vi.fn(() => new Promise<void>(r => { release = r; }));
    render(<Viewer {...base()}
      onKeyDown={(k) => sent.push(`down ${k}`)} onKeyUp={(k) => sent.push(`up ${k}`)}
      onBeforePaste={onBeforePaste} />);

    key('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    key('keydown', { key: 'v', code: 'KeyV', ctrlKey: true });
    key('keyup', { key: 'v', code: 'KeyV', ctrlKey: true });
    key('keyup', { key: 'Control', code: 'ControlLeft' });
    expect(onBeforePaste).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['down Control']);

    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    expect(sent).toEqual(['down Control', 'down v', 'up v', 'up Control']);
  });

  it('forwards keys untouched without clipboard sync', () => {
    const sent: string[] = [];
    render(<Viewer {...base()} onKeyDown={(k) => sent.push(`down ${k}`)} onKeyUp={(k) => sent.push(`up ${k}`)} />);
    key('keydown', { key: 'v', code: 'KeyV', ctrlKey: true });
    key('keyup', { key: 'v', code: 'KeyV', ctrlKey: true });
    expect(sent).toEqual(['down v', 'up v']);
  });

  it('reports clicks and keys as user gestures, even in view-only', () => {
    const onUserGesture = vi.fn();
    render(<Viewer {...base()} isViewOnly onKeyDown={() => {}} onKeyUp={() => {}} onUserGesture={onUserGesture} />);
    act(() => { surface().dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    key('keydown', { key: 'a', code: 'KeyA' });
    expect(onUserGesture).toHaveBeenCalledTimes(2);
  });
});

describe('Viewer mouse', () => {
  it('tells the other machine that a button was let go, also over the black bars', () => {
    const up = vi.fn();
    render(<Viewer {...base()} onMouseUp={up} onKeyDown={() => {}} onKeyUp={() => {}} />);
    act(() => { surface().dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: -50, clientY: -50 })); });
    expect(up).toHaveBeenCalledWith(0);
  });
});
