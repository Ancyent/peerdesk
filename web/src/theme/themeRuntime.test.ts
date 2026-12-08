// @vitest-environment happy-dom
// @vitest-environment-options {"settings": {"disableCSSFileLoading": true}}
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  THEME_LINK_ID, THEME_OFF_KEY, apiAssetUrl, isThemeOff, mountTargetTheme, syncWebTheme, themeCssUrl,
} from './themeRuntime';

const indexHtml = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf-8',
);

function addThemeLink() {
  const link = document.createElement('link');
  link.id = THEME_LINK_ID;
  link.rel = 'stylesheet';
  link.setAttribute('href', '/api/theme.css');
  document.body.appendChild(link);
  return link;
}

function setSearch(search: string) {
  window.history.replaceState(null, '', `/branding${search}`);
}

beforeEach(() => {
  sessionStorage.clear();
  setSearch('');
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('?theme=off', () => {
  it('is off when the address says so, and on otherwise', () => {
    expect(isThemeOff('?theme=off')).toBe(true);
    expect(isThemeOff('')).toBe(false);
  });

  it('is remembered for the tab, and ?theme=on wins over the memory', () => {
    sessionStorage.setItem(THEME_OFF_KEY, '1');
    expect(isThemeOff('')).toBe(true);
    expect(isThemeOff('?theme=on')).toBe(false);
  });

  it('index.html drops the theme link before first paint and remembers it', () => {
    const script = /<script>\s*(\/\/ \?theme=off[\s\S]*?)<\/script>/.exec(indexHtml)?.[1];
    expect(script, 'the inline ?theme=off script is in index.html').toBeTruthy();
    expect(indexHtml).toContain(`id="${THEME_LINK_ID}"`);

    addThemeLink();
    setSearch('?theme=off');
    new Function(script!)();
    expect(document.getElementById(THEME_LINK_ID)).toBeNull();
    expect(sessionStorage.getItem(THEME_OFF_KEY)).toBe('1');

    // ?theme=on clears the memory and leaves the link alone.
    addThemeLink();
    setSearch('?theme=on');
    new Function(script!)();
    expect(document.getElementById(THEME_LINK_ID)).not.toBeNull();
    expect(sessionStorage.getItem(THEME_OFF_KEY)).toBeNull();
  });

  it('keeps the runtime from adding the theme back', () => {
    addThemeLink();
    setSearch('?theme=off');
    syncWebTheme('acct-1');
    expect(document.getElementById(THEME_LINK_ID)).toBeNull();

    mountTargetTheme('appViewer', 'acct-1');
    expect(document.getElementById('pd-theme-appViewer')).toBeNull();
  });
});

describe('theme stylesheet links', () => {
  it('builds the URL for a target and an account', () => {
    expect(themeCssUrl('web')).toBe('/api/theme.css');
    expect(themeCssUrl('web', 'a b')).toBe('/api/theme.css?account=a+b');
    expect(themeCssUrl('appViewer', 'acct', 5)).toBe('/api/theme.css?target=appViewer&account=acct&v=5');
  });

  it('points the page link at the signed-in account', () => {
    const link = addThemeLink();
    syncWebTheme('acct-1');
    expect(link.getAttribute('href')).toBe('/api/theme.css?account=acct-1');
    syncWebTheme(null);
    expect(link.getAttribute('href')).toBe('/api/theme.css');
  });

  it('mounts the session stylesheet after the web theme and removes it on exit', () => {
    addThemeLink();
    const unmount = mountTargetTheme('appViewer', 'acct-1');
    const link = document.getElementById('pd-theme-appViewer') as HTMLLinkElement;
    expect(link.getAttribute('href')).toBe('/api/theme.css?target=appViewer&account=acct-1');
    expect(document.body.lastElementChild).toBe(link);
    unmount();
    expect(document.getElementById('pd-theme-appViewer')).toBeNull();
  });
});

describe('apiAssetUrl', () => {
  it('makes API-relative paths absolute and leaves data URLs alone', () => {
    expect(apiAssetUrl('themes/x/assets/c/images/logo.svg')).toBe('/api/themes/x/assets/c/images/logo.svg');
    expect(apiAssetUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(apiAssetUrl(null)).toBeNull();
  });
});
