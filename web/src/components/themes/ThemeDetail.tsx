import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Modal } from '@pd/ui';
import type { BuiltinThemeOut, ThemeOut, ThemePreview } from '../../api/client';
import { formatDate } from '../../i18n/format';
import { ThemeSwatch } from './ThemeSwatch';
import { currentScheme, formatBytes, issuesByFile, previewGroups, PREVIEW_TARGETS, type PreviewTarget } from './themeModel';
import { useThemeAsset } from './useThemeAsset';

/** Either an uploaded theme or the built-in one; the built-in has no assets,
 *  no provenance and cannot be deleted. */
export type GalleryEntry =
  | { kind: 'uploaded'; theme: ThemeOut }
  | { kind: 'builtin'; theme: BuiltinThemeOut };

interface Props {
  entry: GalleryEntry | null;
  token: string | null;
  busy: boolean;
  onClose: () => void;
  onActivate: (entry: GalleryEntry) => void;
  onDelete: (theme: ThemeOut) => void;
}

const FRAME = {
  width: '100%', aspectRatio: '16 / 10', borderRadius: 8, overflow: 'hidden',
  background: 'var(--bg-base)', border: '1px solid var(--border-dim)',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
} as const;

function PreviewImage({ token, base, preview }: { token: string | null; base: string; preview: ThemePreview }) {
  const { t } = useTranslation('themes');
  const { url, failed } = useThemeAsset(token, base + preview.src);
  return (
    <figure style={{ margin: 0 }}>
      <div style={FRAME}>
        {url
          ? <img src={url} alt={preview.caption ?? ''} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
          : failed ? <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('themes:detail.imageFailed')}</span> : null}
      </div>
      <figcaption style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 6 }}>
        {preview.caption ? `${preview.caption} · ` : ''}{t('themes:detail.authorImage')}
      </figcaption>
    </figure>
  );
}

function PreviewSlider({ token, theme }: { token: string | null; theme: ThemeOut }) {
  const { t } = useTranslation('themes');
  const groups = useMemo(() => previewGroups(theme.manifest.preview, currentScheme()), [theme]);
  const tabs = PREVIEW_TARGETS.filter(target => groups[target].length > 0);
  const [tab, setTab] = useState<PreviewTarget>(tabs[0] ?? 'web');
  const [index, setIndex] = useState(0);
  if (tabs.length === 0) return null;

  const list = groups[tab];
  const current = list[Math.min(index, list.length - 1)];
  const go = (delta: number) => setIndex(i => (i + delta + list.length) % list.length);

  return (
    <div>
      <div role="tablist" aria-label={t('themes:detail.previewsLabel')} style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
        {tabs.map(target => (
          <Button
            key={target}
            variant={target === tab ? 'secondary' : 'ghost'}
            aria-pressed={target === tab}
            onClick={() => { setTab(target); setIndex(0); }}
          >
            {t(`themes:detail.tabs.${target}`)}
          </Button>
        ))}
      </div>
      <PreviewImage token={token} base={theme.asset_base} preview={current} />
      {list.length > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 8 }}>
          <Button variant="icon" aria-label={t('themes:detail.previous')} onClick={() => go(-1)}>‹</Button>
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
            {t('themes:detail.slide', { index: Math.min(index, list.length - 1) + 1, total: list.length })}
          </span>
          <Button variant="icon" aria-label={t('themes:detail.next')} onClick={() => go(1)}>›</Button>
        </div>
      )}
    </div>
  );
}

export function ThemeDetail({ entry, token, busy, onClose, onActivate, onDelete }: Props) {
  const { t } = useTranslation('themes');
  if (!entry) return null;
  const theme = entry.theme;
  const uploaded = entry.kind === 'uploaded' ? entry.theme : null;
  const invalid = uploaded?.invalid_at ? uploaded : null;
  const description = uploaded ? uploaded.manifest.description : (theme as BuiltinThemeOut).description;
  const titleId = 'pd-theme-detail-title';

  return (
    <Modal open onClose={onClose} labelledBy={titleId} width={640}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxHeight: '80vh', overflowY: 'auto' }}>
        <div>
          <h2 id={titleId} style={{ margin: 0, fontSize: 18, color: 'var(--text-1)' }}>{theme.name}</h2>
          <div style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 4 }}>
            {t('themes:gallery.meta', { version: theme.version, author: theme.author_name })}
            {entry.kind === 'builtin' && <> · {t('themes:gallery.builtinBadge')}</>}
            {theme.is_active && <> · {t('themes:gallery.activeBadge')}</>}
          </div>
        </div>

        {invalid && (
          <div style={{ border: '1px solid var(--red)', background: 'var(--red-bg)', borderRadius: 8, padding: 12 }}>
            <InlineError size={13}>{t('themes:detail.invalidTitle')}</InlineError>
            <p style={{ margin: '6px 0', fontSize: 12, color: 'var(--text-2)' }}>{t('themes:detail.invalidBody')}</p>
            <IssueList issues={invalid.invalid_issues ?? []} />
          </div>
        )}

        {uploaded && <PreviewSlider token={token} theme={uploaded} />}

        <figure style={{ margin: 0 }}>
          <div style={{ ...FRAME, maxWidth: 320 }}>
            <ThemeSwatch swatch={theme.swatch} scheme={currentScheme()} label={t('themes:detail.generated')} />
          </div>
          <figcaption style={{ fontSize: 12, color: 'var(--text-3)', marginTop: 6 }}>{t('themes:detail.generated')}</figcaption>
        </figure>

        {description && <p style={{ margin: 0, fontSize: 14, color: 'var(--text-2)', lineHeight: 1.5 }}>{description}</p>}

        <div>
          <h3 style={{ margin: '0 0 6px', fontSize: 13, color: 'var(--text-2)' }}>{t('themes:detail.provenance')}</h3>
          {uploaded ? (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: 'var(--text-3)', lineHeight: 1.7 }}>
              <li>{t('themes:detail.installed', { date: formatDate(uploaded.created_at) })}</li>
              {uploaded.updated_at !== uploaded.created_at && (
                <li>{t('themes:detail.updated', { date: formatDate(uploaded.updated_at) })}</li>
              )}
              <li>{t('themes:detail.size', { size: formatBytes(uploaded.total_bytes) })}</li>
              <li>{t('themes:detail.surface', { surface: uploaded.validated_surface })}</li>
              <li style={{ fontFamily: 'ui-monospace, monospace' }}>{t('themes:detail.checksum', { checksum: uploaded.checksum.slice(0, 16) })}</li>
            </ul>
          ) : (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-3)' }}>{t('themes:detail.builtinProvenance')}</p>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          {uploaded && (
            <Button variant="danger" disabled={busy} onClick={() => onDelete(uploaded)}>
              {t('themes:actions.delete')}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>{t('themes:actions.close')}</Button>
          <Button
            disabled={theme.is_active || Boolean(invalid)}
            loading={busy}
            onClick={() => onActivate(entry)}
          >
            {t('themes:actions.activate')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function IssueList({ issues }: { issues: { file: string; code: string; message: string; line: number | null }[] }) {
  const { t } = useTranslation('themes');
  return (
    <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
      {issuesByFile(issues).map(group => (
        <li key={group.file}>
          <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12, color: 'var(--text-1)', fontWeight: 600 }}>
            {group.file}
          </div>
          <ul style={{ margin: '2px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--text-2)' }}>
            {group.issues.map((issue, i) => (
              <li key={i}>
                {issue.line != null && (
                  <span style={{ color: 'var(--text-3)' }}>{t('themes:upload.line', { line: issue.line })}: </span>
                )}
                {issue.message}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
