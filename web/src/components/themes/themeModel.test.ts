import { describe, expect, it } from 'vitest';
import { formatBytes, issuesByFile, previewGroups } from './themeModel';

describe('previewGroups', () => {
  const previews = [
    { src: 'a.png', target: 'web', theme: 'dark' },
    { src: 'b.png', target: 'web', theme: 'light' },
    { src: 'c.png' },
    { src: 'd.png', target: 'appViewer', theme: 'light' },
    { src: 'e.png', target: 'desktop' },
    { src: 'f.png', target: 'nonsense' },
  ];

  it('groups by target, untargeted and unknown into Web, following the scheme', () => {
    const dark = previewGroups(previews, 'dark');
    expect(dark.web.map(p => p.src)).toEqual(['a.png', 'c.png', 'f.png']);
    expect(dark.desktop.map(p => p.src)).toEqual(['e.png']);
    const light = previewGroups(previews, 'light');
    expect(light.web.map(p => p.src)).toEqual(['b.png', 'c.png', 'f.png']);
  });

  it('shows the other scheme rather than nothing', () => {
    expect(previewGroups(previews, 'dark').appViewer.map(p => p.src)).toEqual(['d.png']);
  });

  it('copes with no previews', () => {
    expect(previewGroups(undefined, 'dark')).toEqual({ web: [], appViewer: [], desktop: [] });
  });
});

describe('issuesByFile', () => {
  it('groups by file, archive-level issues first, lines in order', () => {
    const groups = issuesByFile([
      { file: 'css/web.css', code: 'x', message: 'second', line: 9 },
      { file: '<archive>', code: 'y', message: 'zip', line: null },
      { file: 'css/web.css', code: 'x', message: 'first', line: 2 },
      { file: 'css/tokens.css', code: 'z', message: 'tok', line: 1 },
    ]);
    expect(groups.map(g => g.file)).toEqual(['<archive>', 'css/tokens.css', 'css/web.css']);
    expect(groups[2].issues.map(i => i.message)).toEqual(['first', 'second']);
  });
});

describe('formatBytes', () => {
  it('uses a readable unit', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(20 * 1024 * 1024)).toBe('20 MB');
  });
});
