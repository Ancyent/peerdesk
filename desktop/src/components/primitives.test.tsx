// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { StatusPill, approvalTone } from './StatusPill';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

describe('StatusPill', () => {
  it('maps approval states to tones', () => {
    expect(approvalTone('denied')).toBe('bad');
    expect(approvalTone('pending')).toBe('warn');
    expect(approvalTone('approved')).toBe('ok');
    expect(approvalTone('standalone')).toBe('ok');
  });

  it('paints each tone from the theme tokens', () => {
    render(<>
      <StatusPill tone="bad">x</StatusPill>
      <StatusPill tone="warn">y</StatusPill>
      <StatusPill tone="ok">z</StatusPill>
    </>);
    const color = (tone: string) => (document.querySelector(`[data-tone="${tone}"]`) as HTMLElement).style.color;
    expect(color('bad')).toBe('var(--red)');
    expect(color('warn')).toBe('var(--yellow)');
    expect(color('ok')).toBe('var(--green)');
  });
});
