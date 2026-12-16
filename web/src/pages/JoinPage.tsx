import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, LinkButton, useSegmentedStyles } from '@pd/ui';
import { api, type Release, type TokenState } from '../api/client';
import { AuthFrame } from '../components/AuthFrame';
import { useBrandingContext } from '../branding/BrandingContext';
import { formatSize } from './downloads/osData';
import { appLink, downloadsFor, systemOf, type Computer } from '../setup/setupLink';

const COMPUTERS: Computer[] = ['windows', 'macos', 'linux'];
const note = { margin: 0, color: 'var(--text-2)', lineHeight: 1.5 } as const;
const go = (href: string) => () => { window.location.href = href; };

/** Opened from a setup link, on the computer that is to be joined: download
 *  PeerDesk, then hand the link to it. Nothing to type, no account needed. */
export function JoinPage({ token }: { token: string }) {
  const { t, i18n } = useTranslation('join');
  const { brand_name } = useBrandingContext();
  const brand = brand_name || 'PeerDesk';
  const [link, setLink] = useState<TokenState | 'failed' | null>(null);
  const [release, setRelease] = useState<Release | null>(null);
  const detected = systemOf(navigator.userAgent, navigator.maxTouchPoints ?? 0);
  const [computer, setComputer] = useState<Computer>(detected && detected !== 'phone' ? detected : 'windows');
  const [copied, setCopied] = useState(false);
  useSegmentedStyles();

  useEffect(() => {
    api.tokens.state(token).then(setLink, () => setLink('failed'));
    api.releases.latest().then(setRelease, () => setRelease(null));
  }, [token]);

  const frame = (title: string, body: ReactNode) => (
    <AuthFrame title={title} onSubmit={() => {}}>{body}</AuthFrame>
  );

  if (link === null) return frame(t('join:checking'), null);
  if (link === 'failed') return frame(t('join:failed.title'), <p style={note}>{t('join:failed.body')}</p>);
  if (link.state !== 'valid') return frame(t(`join:${link.state}.title`), <p style={note}>{t('join:askAgain')}</p>);
  if (detected === 'phone') return frame(t('join:phone.title'), <p style={note}>{t('join:phone.body')}</p>);

  const files = release ? downloadsFor(release.assets, computer) : [];
  const app = appLink(window.location.origin, token);
  const until = link.expires_at
    ? new Date(link.expires_at).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' })
    : '';
  const copy = () => {
    navigator.clipboard.writeText(app).then(() => setCopied(true), () => setCopied(false));
  };

  return frame(link.name ? t('join:titleNamed', { name: link.name }) : t('join:title'), (
    <>
      <p style={note}>{t('join:intro', { brand })}</p>

      <section style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 15 }}>{t('join:step1')}</h2>
        <div data-pd-seg role="group" aria-label={t('join:system')} style={{ width: 'fit-content', flexWrap: 'wrap' }}>
          {COMPUTERS.map(c => (
            <button key={c} type="button" aria-pressed={c === computer} onClick={() => setComputer(c)}>{t(`join:computers.${c}`)}</button>
          ))}
        </div>
        {files.length === 0
          ? <p style={note}>{release ? t('join:noDownload') : t('join:loadingDownloads')}</p>
          : files.map((f, i) => (
            <LinkButton key={f.name} variant={i === 0 ? 'primary' : 'secondary'} href={f.browser_download_url} onClick={go(f.browser_download_url)}>
              {t('join:download', { file: f.name.replace(/^.*\./, '.'), size: formatSize(f.size) })}
            </LinkButton>
          ))}
      </section>

      <section style={{ display: 'grid', gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 15 }}>{t('join:step2')}</h2>
        <LinkButton href={app} onClick={go(app)}>{t('join:open')}</LinkButton>
        <p style={{ ...note, fontSize: 13 }}>{t('join:openNote')}</p>
      </section>

      <details>
        <summary style={{ cursor: 'pointer', color: 'var(--text-2)' }}>{t('join:notOpening')}</summary>
        <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          <p style={{ ...note, fontSize: 13 }}>{t('join:pasteNote')}</p>
          <Button variant="secondary" onClick={copy}>{copied ? t('join:copied') : t('join:copy')}</Button>
        </div>
      </details>

      {until && <p style={{ ...note, fontSize: 12 }}>{t('join:once', { until })}</p>}
    </>
  ));
}
