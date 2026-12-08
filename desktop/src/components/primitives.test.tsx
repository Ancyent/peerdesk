// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RadioGroup } from './RadioGroup';
import { SectionTitle } from './SectionTitle';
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

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Bravo', desc: 'Second' },
  { value: 'c', label: 'Charlie' },
] as const;

type V = (typeof OPTIONS)[number]['value'];

function Harness({ initial, onChange }: { initial: V; onChange?: (v: V) => void }) {
  const [value, setValue] = useState<V>(initial);
  return (
    <RadioGroup
      label="Letters"
      value={value}
      options={[...OPTIONS]}
      onChange={(v) => { setValue(v); onChange?.(v); }}
    />
  );
}

const radios = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
const checked = () => radios().find((r) => r.getAttribute('aria-checked') === 'true');
const key = (el: Element, k: string) =>
  act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });

describe('RadioGroup', () => {
  it('is a radiogroup named by its visible title', () => {
    render(<Harness initial="b" />);
    const group = document.querySelector('[role="radiogroup"]')!;
    const title = document.getElementById(group.getAttribute('aria-labelledby')!)!;
    expect(title.textContent).toBe('Letters');
    expect(title.tagName).toBe('H3');
    expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
    expect(checked()!.textContent).toBe('BravoSecond');
  });

  it('keeps one tab stop, on the checked option', () => {
    render(<Harness initial="c" />);
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, -1, 0]);
  });

  it('selects on click', () => {
    const onChange = vi.fn();
    render(<Harness initial="a" onChange={onChange} />);
    act(() => { radios()[2].click(); });
    expect(onChange).toHaveBeenCalledWith('c');
    expect(checked()!.dataset.value).toBe('c');
  });

  it('moves and selects with the arrow keys, wrapping at the ends', () => {
    const onChange = vi.fn();
    render(<Harness initial="a" onChange={onChange} />);
    key(radios()[0], 'ArrowDown');
    expect(checked()!.dataset.value).toBe('b');
    expect(document.activeElement).toBe(radios()[1]);
    key(radios()[1], 'ArrowRight');
    expect(checked()!.dataset.value).toBe('c');
    key(radios()[2], 'ArrowDown');
    expect(checked()!.dataset.value).toBe('a');
    key(radios()[0], 'ArrowUp');
    expect(checked()!.dataset.value).toBe('c');
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(['b', 'c', 'a', 'c']);
  });

  it('jumps with Home and End', () => {
    render(<Harness initial="b" />);
    key(radios()[1], 'End');
    expect(checked()!.dataset.value).toBe('c');
    key(radios()[2], 'Home');
    expect(checked()!.dataset.value).toBe('a');
  });
});

describe('SectionTitle', () => {
  it('renders a heading by default and a div on request', () => {
    render(<><SectionTitle id="one">First</SectionTitle><SectionTitle as="div">Second</SectionTitle></>);
    expect(document.getElementById('one')!.tagName).toBe('H3');
    expect(document.getElementById('one')!.textContent).toBe('First');
    const second = Array.from(document.querySelectorAll('div')).find((d) => d.textContent === 'Second');
    expect(second).toBeDefined();
  });

  it('takes layout overrides but keeps the shared look', () => {
    render(<SectionTitle id="t" style={{ marginTop: 24 }}>X</SectionTitle>);
    const el = document.getElementById('t')!;
    expect(el.style.marginTop).toBe('24px');
    expect(el.style.textTransform).toBe('uppercase');
    expect(el.style.color).toBe('var(--text-2)');
  });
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
