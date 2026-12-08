import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, useConfirm, useNotify } from '@pd/ui';
import { api, type ThemeListOut, type ThemeOut, type ThemeUploadOut } from '../../api/client';
import { localizeError } from '../../api/errors';
import { useAuth } from '../../auth/useAuth';
import { useBrandingReload } from '../../branding/BrandingContext';
import { reloadWebTheme } from '../../theme/themeRuntime';
import { ThemeDetail, type GalleryEntry } from './ThemeDetail';
import { ThemeEscapePanel } from './ThemeEscapeHatch';
import { ThemeSwatch } from './ThemeSwatch';
import { ThemeUpload } from './ThemeUpload';
import { currentScheme, formatBytes } from './themeModel';
import { useThemeAsset } from './useThemeAsset';

function Badge({ children, tone = 'accent' }: { children: string; tone?: 'accent' | 'red' | 'muted' }) {
  const colors = {
    accent: { color: 'var(--accent-ink)', background: 'var(--accent)' },
    red: { color: 'var(--red)', background: 'var(--red-bg)' },
    muted: { color: 'var(--text-2)', background: 'var(--bg-hover)' },
  }[tone];
  return (
    <span style={{ ...colors, fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 999, textTransform: 'uppercase', letterSpacing: 0.4 }}>
      {children}
    </span>
  );
}

function Cover({ entry, token }: { entry: GalleryEntry; token: string | null }) {
  const first = entry.kind === 'uploaded' ? entry.theme.manifest.preview?.[0] : undefined;
  const path = entry.kind === 'uploaded' && first ? entry.theme.asset_base + first.src : null;
  const { url } = useThemeAsset(token, path);
  if (url) {
    return (
      <div style={{ aspectRatio: '16 / 10', background: 'var(--bg-base)' }}>
        <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
      </div>
    );
  }
  return <ThemeSwatch swatch={entry.theme.swatch} scheme={currentScheme()} />;
}

function Card({ entry, token, onOpen }: { entry: GalleryEntry; token: string | null; onOpen: () => void }) {
  const { t } = useTranslation('themes');
  const theme = entry.theme;
  const invalid = entry.kind === 'uploaded' && Boolean(entry.theme.invalid_at);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t('themes:gallery.open', { name: theme.name })}
      style={{
        display: 'flex', flexDirection: 'column', padding: 0, textAlign: 'left', cursor: 'pointer',
        borderRadius: 'var(--radius)', overflow: 'hidden', background: 'var(--bg-surface)',
        border: theme.is_active ? '2px solid var(--accent)' : '1px solid var(--border-dim)',
        color: 'inherit', font: 'inherit',
      }}
    >
      <Cover entry={entry} token={token} />
      <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>{theme.name}</span>
          {theme.is_active && <Badge>{t('themes:gallery.activeBadge')}</Badge>}
          {entry.kind === 'builtin' && <Badge tone="muted">{t('themes:gallery.builtinBadge')}</Badge>}
          {invalid && <Badge tone="red">{t('themes:gallery.invalidBadge')}</Badge>}
        </div>
        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
          {t('themes:gallery.meta', { version: theme.version, author: theme.author_name })}
        </span>
      </div>
    </button>
  );
}

/** The theme gallery: upload, template, cards, detail, activate, delete,
 *  revert. Admin-only, as the API behind it is. */
export function ThemeGallery() {
  const { t } = useTranslation('themes');
  const { accessToken } = useAuth();
  const { notify } = useNotify();
  const confirm = useConfirm();
  const reloadBranding = useBrandingReload();
  const [data, setData] = useState<ThemeListOut | null>(null);
  const [loadError, setLoadError] = useState('');
  const [open, setOpen] = useState<GalleryEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [templateBusy, setTemplateBusy] = useState(false);

  // Bumped to load the list again; the effect below does the loading.
  const [generation, setGeneration] = useState(0);
  const load = useCallback(() => setGeneration(g => g + 1), []);

  useEffect(() => {
    if (!accessToken) return undefined;
    let cancelled = false;
    api.themes.list(accessToken)
      .then((d) => { if (!cancelled) { setData(d); setLoadError(''); } })
      .catch((e) => { if (!cancelled) setLoadError(localizeError(e)); });
    return () => { cancelled = true; };
  }, [accessToken, generation]);

  /** The look changed: re-fetch theme.css and the effective branding. */
  const applied = async () => {
    reloadWebTheme();
    await reloadBranding();
    load();
  };

  const active = data?.themes.find(th => th.is_active) ?? null;

  const revert = async () => {
    if (!accessToken || !active) return;
    setBusy(true);
    try {
      await api.themes.deactivate(accessToken, active.id);
      notify.success(t('themes:notify.reverted'));
      setOpen(null);
      await applied();
    } catch (e) {
      notify.error(t('themes:notify.revertFailed'), { detail: localizeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const activate = async (entry: GalleryEntry) => {
    if (entry.kind === 'builtin') { await revert(); return; }
    if (!accessToken) return;
    setBusy(true);
    try {
      await api.themes.activate(accessToken, entry.theme.id);
      notify.success(t('themes:notify.activated', { name: entry.theme.name }));
      setOpen(null);
      await applied();
    } catch (e) {
      notify.error(t('themes:notify.activateFailed'), { detail: localizeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (theme: ThemeOut) => {
    if (!accessToken) return;
    const ok = await confirm({
      title: t('themes:confirmDelete.title'),
      message: theme.is_active
        ? t('themes:confirmDelete.messageActive', { name: theme.name })
        : t('themes:confirmDelete.message', { name: theme.name }),
      confirmLabel: t('themes:confirmDelete.confirm'),
      cancelLabel: t('themes:confirmDelete.cancel'),
      tone: 'danger',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.themes.remove(accessToken, theme.id);
      notify.success(t('themes:notify.deleted', { name: theme.name }));
      setOpen(null);
      if (theme.is_active) await applied(); else load();
    } catch (e) {
      notify.error(t('themes:notify.deleteFailed'), { detail: localizeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const uploaded = async (result: ThemeUploadOut) => {
    const name = result.theme.name;
    const message = !result.replaced ? t('themes:upload.installed', { name })
      : result.theme.is_active ? t('themes:upload.replacedActive', { name })
        : t('themes:upload.replaced', { name });
    notify.success(message, result.ignored.length > 0
      ? { detail: t('themes:upload.ignored', { files: result.ignored.join(', ') }) }
      : undefined);
    if (result.theme.is_active) await applied(); else load();
  };

  const downloadTemplate = async () => {
    if (!accessToken) return;
    setTemplateBusy(true);
    try {
      const blob = await api.themes.template(accessToken);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'peerdesk-theme-template.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      notify.error(t('themes:notify.templateFailed'), { detail: localizeError(e) });
    } finally {
      setTemplateBusy(false);
    }
  };

  const entries: GalleryEntry[] = data
    ? [{ kind: 'builtin', theme: data.builtin }, ...data.themes.map(th => ({ kind: 'uploaded' as const, theme: th }))]
    : [];

  return (
    <section aria-labelledby="pd-themes-heading" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div>
        <h2 id="pd-themes-heading" style={{ margin: '0 0 4px', fontSize: 16, color: 'var(--text-1)' }}>
          {t('themes:gallery.heading')}
        </h2>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-3)', lineHeight: 1.5 }}>{t('themes:gallery.intro')}</p>
      </div>

      <ThemeEscapePanel canRevert={Boolean(active)} reverting={busy} onRevert={() => void revert()} />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 320px' }}>
          <ThemeUpload
            token={accessToken}
            maxBytes={data?.limits.max_archive_bytes ?? 20 * 1024 * 1024}
            onUploaded={(r) => void uploaded(r)}
          />
        </div>
        <Button variant="secondary" loading={templateBusy} onClick={() => void downloadTemplate()}>
          {t('themes:actions.downloadTemplate')}
        </Button>
      </div>

      {loadError && <InlineError size={13}>{t('themes:gallery.loadFailed')}: {loadError}</InlineError>}
      {!data && !loadError && <div style={{ fontSize: 13, color: 'var(--text-3)' }}>{t('themes:gallery.loading')}</div>}

      {data && (
        <>
          <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
            {t('themes:gallery.usage', {
              count: data.usage.count, max: data.limits.max_themes,
              used: formatBytes(data.usage.bytes), maxBytes: formatBytes(data.limits.max_bytes),
            })}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 14 }}>
            {entries.map(entry => (
              <Card
                key={entry.kind === 'builtin' ? 'builtin' : entry.theme.id}
                entry={entry}
                token={accessToken}
                onOpen={() => setOpen(entry)}
              />
            ))}
          </div>
          {data.themes.length === 0 && (
            <div style={{ fontSize: 13, color: 'var(--text-3)' }}>{t('themes:gallery.empty')}</div>
          )}
        </>
      )}

      <ThemeDetail
        entry={open}
        token={accessToken}
        busy={busy}
        onClose={() => setOpen(null)}
        onActivate={(e) => void activate(e)}
        onDelete={(th) => void remove(th)}
      />
    </section>
  );
}
