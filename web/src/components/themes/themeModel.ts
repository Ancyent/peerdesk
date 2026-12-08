import type { ThemeIssue, ThemePreview } from '../../api/client';

export const PREVIEW_TARGETS = ['web', 'appViewer', 'desktop'] as const;
export type PreviewTarget = (typeof PREVIEW_TARGETS)[number];

export function currentScheme(): 'dark' | 'light' {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

/** Previews grouped into the Web / Session / Desktop tabs.
 *
 *  A preview with no target belongs to Web. Within a tab, previews made for
 *  the page's current colour scheme (or for none) are shown; if a tab has
 *  only previews for the other scheme, those are shown rather than nothing. */
export function previewGroups(
  previews: ThemePreview[] | undefined, scheme: 'dark' | 'light',
): Record<PreviewTarget, ThemePreview[]> {
  const groups: Record<PreviewTarget, ThemePreview[]> = { web: [], appViewer: [], desktop: [] };
  for (const p of previews ?? []) {
    const target = (PREVIEW_TARGETS as readonly string[]).includes(p.target ?? '')
      ? (p.target as PreviewTarget) : 'web';
    groups[target].push(p);
  }
  for (const target of PREVIEW_TARGETS) {
    const matching = groups[target].filter(p => !p.theme || p.theme === scheme);
    if (matching.length > 0) groups[target] = matching;
  }
  return groups;
}

/** Validation issues grouped by file, files in name order and the archive's
 *  own issues ("<archive>") first; within a file, by line. */
export function issuesByFile(issues: ThemeIssue[]): { file: string; issues: ThemeIssue[] }[] {
  const map = new Map<string, ThemeIssue[]>();
  for (const issue of issues) {
    const list = map.get(issue.file) ?? [];
    list.push(issue);
    map.set(issue.file, list);
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a.startsWith('<') ? -1 : b.startsWith('<') ? 1 : a.localeCompare(b)))
    .map(([file, list]) => ({
      file,
      issues: [...list].sort((x, y) => (x.line ?? 0) - (y.line ?? 0)),
    }));
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
