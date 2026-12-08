// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { THEME_STYLE_ID, loadDesktopTheme } from './desktopTheme';

const styleText = () => document.getElementById(THEME_STYLE_ID)?.textContent ?? null;

function invoker(answers: Record<string, () => Promise<unknown>>) {
  const calls: string[] = [];
  const invoke = (<T,>(cmd: string): Promise<T> => {
    calls.push(cmd);
    return (answers[cmd] ?? (() => Promise.reject(new Error('unknown'))))() as Promise<T>;
  });
  return { invoke, calls };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('desktop theme', () => {
  it('applies the cached copy first, then the fresh one', async () => {
    const seen: (string | null)[] = [];
    const { invoke, calls } = invoker({
      theme_css_cached: async () => ':root{--accent:#111111}',
      theme_css_refresh: async () => {
        seen.push(styleText());
        return ':root{--accent:#222222}';
      },
    });
    await loadDesktopTheme(invoke);
    expect(calls).toEqual(['theme_css_cached', 'theme_css_refresh']);
    // The cache was on screen while the network was asked.
    expect(seen).toEqual([':root{--accent:#111111}']);
    expect(styleText()).toBe(':root{--accent:#222222}');
  });

  it('keeps the cached copy when the server cannot be reached', async () => {
    const { invoke } = invoker({
      theme_css_cached: async () => ':root{--accent:#111111}',
      theme_css_refresh: async () => { throw new Error('offline'); },
    });
    await loadDesktopTheme(invoke);
    expect(styleText()).toBe(':root{--accent:#111111}');
  });

  it('injects nothing when there is neither cache nor server: the bundled look stays', async () => {
    const { invoke } = invoker({
      theme_css_cached: async () => null,
      theme_css_refresh: async () => null,
    });
    await loadDesktopTheme(invoke);
    expect(document.getElementById(THEME_STYLE_ID)).toBeNull();
  });

  it('puts the theme after the bundled styles, as text', async () => {
    document.body.appendChild(document.createElement('div'));
    const hostile = '</style><script>window.__pwned = true</script>';
    const { invoke } = invoker({
      theme_css_cached: async () => hostile,
      theme_css_refresh: async () => null,
    });
    await loadDesktopTheme(invoke);
    const el = document.getElementById(THEME_STYLE_ID)!;
    expect(el.tagName).toBe('STYLE');
    expect(document.body.lastElementChild).toBe(el);
    expect(el.textContent).toBe(hostile);
    expect(document.querySelector('script')).toBeNull();
    expect((window as unknown as { __pwned?: boolean }).__pwned).toBeUndefined();
  });

  it('never throws, even outside Tauri', async () => {
    const invoke = vi.fn(() => { throw new Error('no tauri'); }) as unknown as <T>(cmd: string) => Promise<T>;
    await expect(loadDesktopTheme(invoke)).resolves.toBeUndefined();
  });
});
