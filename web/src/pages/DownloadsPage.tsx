import { useEffect, useId, useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Button, Group, Input, Row, ROW_BUTTON, useNotify, useSegmentedStyles } from '@pd/ui';
import { Icon } from '@pd/machines';
import { PageHeader } from '../components/PageHeader';
import { useAuth } from '../auth/useAuth';
import { api, ApiError, type RegistrationTokenOut, type Release, type ReleaseAsset } from '../api/client';
import { localizeError } from '../api/errors';
import { getConfig } from '../config';
import { CodeBlock } from '../components/CodeBlock';
import { TreePicker } from '../components/TreePicker';
import { placementFor, type PickerNode } from '@pd/machines';
import { OS_TABS, assetLabel, AGENT_ARGS, LINUX_DISTROS, AGENT_UNINSTALL_LINUX, AGENT_UNINSTALL_WINDOWS, formatSize, uninstallHint, DEFAULT_LINUX_PACKAGE, type OsId } from './downloads/osData';
import { buildCommand, type InstallMode } from './downloads/commands';

const AGENT_FILE = /peerdesk-agent/i;

/** One of a few, all in sight: the system, the distribution, how to install. */
function Choice<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string; title?: string; disabled?: boolean }[]; onChange: (v: T) => void;
}) {
  useSegmentedStyles();
  return (
    <div data-pd-seg role="group" aria-label={label} style={{ flexWrap: 'wrap', width: 'fit-content', maxWidth: '100%' }}>
      {options.map(o => (
        <button key={o.value} type="button" aria-pressed={o.value === value} disabled={o.disabled} title={o.title} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A command and what it is for, inside a group. */
function Command({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gap: 8, padding: '12px 16px' }}>
      {label && <p>{label}</p>}
      {children}
    </div>
  );
}

export function DownloadsPage({ os, onOsChange }: { os: OsId; onOsChange: (os: OsId) => void }) {
  const { t } = useTranslation('downloads');
  const { accessToken } = useAuth();
  const { notify } = useNotify();
  const releasesUrl = getConfig().releasesUrl;

  const [release, setRelease] = useState<Release | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading');
  const [errorMessage, setErrorMessage] = useState('');
  const [placement, setPlacement] = useState<PickerNode | null>(null);
  const [token, setToken] = useState<RegistrationTokenOut | null>(null);
  const [generating, setGenerating] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [distro, setDistro] = useState('ubuntu');
  const [pw, setPw] = useState('');
  const [mode, setMode] = useState<InstallMode>('auto');
  const [machineName, setMachineName] = useState('');
  const machineNameId = useId();
  const passwordId = useId();

  useEffect(() => {
    // Our own API mirrors GitHub releases. Calling api.github.com from the
    // browser capped everyone behind one NAT at 60 requests/hour and broke
    // outright for clients with no route to GitHub.
    api.releases
      .latest()
      .then((data) => { setRelease(data); setState('ok'); })
      .catch((e) => {
        setErrorMessage(e instanceof ApiError ? localizeError(e) : '');
        setState('error');
      });
  }, []);

  useEffect(() => {
    if (!token) return;
    const expiry = new Date(token.expires_at).getTime();
    const tick = () => setSecondsLeft(Math.max(0, Math.floor((expiry - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [token]);

  const generate = async () => {
    if (!accessToken) return;
    setGenerating(true);
    try {
      const tok = await api.tokens.create(accessToken, {
        ...(placement ? placementFor(placement) : {}),
        ...(machineName.trim() ? { name: machineName.trim() } : {}),
      });
      setToken(tok);
    } catch (e) {
      notify.error(t('notify:downloads.tokenFailed'), { detail: localizeError(e) });
    }
    finally { setGenerating(false); }
  };

  const origin = window.location.origin;
  const fmt = (s: number) => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  // Detached signatures (<asset>.sig) are for the updaters, not for people.
  const assetsFor = (m: (n: string) => boolean) =>
    (release?.assets ?? []).filter((a) => !/\.sig$/i.test(a.name) && m(a.name));

  // assetLabel() returns either a `downloads:assetLabel.*` key or a plain
  // string (technical extension label or, as a last resort, the raw
  // filename) — only resolve the former through t().
  const assetDisplayLabel = (name: string) => {
    const raw = assetLabel(name);
    return raw.startsWith('downloads:') ? t(raw) : raw;
  };

  const dl = (a: ReleaseAsset) => (
    <Row key={a.name} strong label={assetDisplayLabel(a.name)} note={[a.name, formatSize(a.size)].filter(Boolean).join(' · ')}>
      <a data-pd-download href={a.browser_download_url} aria-label={`${t('downloads:page.download')} ${a.name}`}>
        <Icon name="download" size={15} />{t('downloads:page.download')}
      </a>
    </Row>
  );
  const none = (text: string) => <Row label={<span style={{ color: 'var(--text-2)' }}>{text}</span>} />;

  const tab = OS_TABS.find(x => x.id === os) ?? OS_TABS[0];
  const isLinux = tab.id === 'linux';
  const assets = assetsFor(tab.match);
  const agentAssets = assets.filter(a => AGENT_FILE.test(a.name));
  const d = LINUX_DISTROS.find(x => x.id === distro) ?? LINUX_DISTROS[0];
  const viewerAsset = isLinux ? assets.find(a => d.match(a.name)) : undefined;
  const appAssets = isLinux ? [viewerAsset].filter(a => a !== undefined) : assets.filter(a => !AGENT_FILE.test(a.name));

  return (
    <div data-pd-page>
      <PageHeader
        title={t('downloads:page.title')}
        meta={release && <span data-pd-tag style={{ margin: 0 }}>{release.tag_name}</span>}
        // `||`, not `??`: a manifest can carry html_url as an empty string, not
        // just as a missing key. A locally built release has no release page at
        // all, and even the GitHub mirror stores `rel.get("html_url", "")`. `??`
        // passes "" straight through and renders href="", which reloads the
        // current page instead of opening the releases list.
        subtitle={
          <a href={release?.html_url || releasesUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
            {t('downloads:page.allReleasesLink')}
          </a>
        }
      />

      {state === 'loading' && <p style={{ color: 'var(--text-2)' }}>{t('downloads:page.loadingRelease')}</p>}
      {state === 'error' && (
        <Group>
          <Row label={<>{t('downloads:page.loadError')}{errorMessage && ` (${errorMessage})`}</>}>
            <a href={releasesUrl} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>{t('downloads:page.openReleases')}</a>
          </Row>
        </Group>
      )}

      {/* A token and its command work without the list of files. */}
      {state !== 'loading' && (
        <>
          <Choice
            label={t('downloads:page.system')} value={os} onChange={onOsChange}
            options={OS_TABS.map(x => ({ value: x.id, label: t(x.label), disabled: !x.enabled }))}
          />

          {release && <Group title={t('downloads:page.app')} note={t(tab.id === 'android' ? 'downloads:page.appNoteViewer' : tab.id === 'macos' ? 'downloads:page.appNoteMac' : 'downloads:page.appNote')}>
            {isLinux && (
              <div style={{ padding: '12px 16px' }}>
                <Choice
                  label={t('downloads:page.distro')} value={distro} onChange={setDistro}
                  options={LINUX_DISTROS.map(x => ({ value: x.id, label: t(x.label) }))}
                />
              </div>
            )}
            {appAssets.map(dl)}
            {appAssets.length === 0 && none(isLinux
              ? t('downloads:page.noPackageForDistro', { distro: t(d.label), tag: release.tag_name })
              : t('downloads:page.noFileForOs', { os: t(tab.label), tag: release.tag_name }))}
            {tab.id === 'macos' && appAssets.length > 0 && <Row label={t('downloads:page.firstOpenMac')} />}
            {viewerAsset && (
              <Command label={t('downloads:page.installWith')}>
                <CodeBlock code={d.installHint.replace(/<file>/g, viewerAsset.name)} />
              </Command>
            )}
          </Group>}

          {tab.hasDeploy && (
            <Group title={t('downloads:page.agent')} note={t('downloads:page.agentNote')}>
              {!token ? (
                <div data-pd-form-row>
                  <div>
                    <label htmlFor={machineNameId} className="pd-sr-only">{t('downloads:page.machineNameLabel')}</label>
                    <Input id={machineNameId} value={machineName} onChange={setMachineName}
                      placeholder={t('downloads:page.machineNamePlaceholder')} autoComplete="off" />
                  </div>
                  <TreePicker value={placement} onChange={setPlacement} disabled={!accessToken} />
                  <Button onClick={generate} disabled={generating || !accessToken}>
                    {generating ? t('downloads:page.generating') : t('downloads:page.generateToken')}
                  </Button>
                </div>
              ) : (
                <Row
                  label={<code style={{ fontSize: 18, fontWeight: 700, letterSpacing: 2, userSelect: 'all' }}>{token.token}</code>}
                  note={<>{secondsLeft > 0 ? t('downloads:page.expiresIn', { time: fmt(secondsLeft) }) : t('downloads:page.expired')} · {t('downloads:page.usedOnce')}</>}
                >
                  <Button variant="secondary" onClick={() => setToken(null)} style={ROW_BUTTON}>{t('downloads:page.anotherToken')}</Button>
                </Row>
              )}
              <div data-pd-form-row>
                <div>
                  <label htmlFor={passwordId} className="pd-sr-only">{t('downloads:page.passwordLabel')}</label>
                  <Input id={passwordId} value={pw} onChange={setPw} placeholder={t('downloads:page.passwordPlaceholder')} autoComplete="off" />
                </div>
                {isLinux && (
                  <Choice
                    label={t('downloads:page.modeLabel')} value={mode} onChange={setMode}
                    options={[
                      { value: 'auto', label: t('downloads:page.modeAuto'), title: t('downloads:page.modeAutoTitle') },
                      { value: 'headless', label: t('downloads:page.modeHeadless'), title: t('downloads:page.modeHeadlessTitle') },
                      { value: 'gui', label: t('downloads:page.modeGui'), title: t('downloads:page.modeGuiTitle') },
                    ]}
                  />
                )}
              </div>
              <Command label={t(isLinux ? 'downloads:page.runInTerminal' : 'downloads:page.runInPowerShell')}>
                <CodeBlock
                  code={buildCommand(tab.id, { origin, token: token?.token ?? null, password: pw.trim() || undefined, mode: isLinux ? mode : undefined })}
                  empty={t('downloads:page.generateTokenFirst')}
                />
              </Command>
              {agentAssets.map(dl)}
            </Group>
          )}

          <Group title={t('downloads:page.uninstall')}>
            {isLinux && (
              <>
                <div style={{ padding: '12px 16px', color: 'var(--text-2)' }}>
                  <Trans
                    i18nKey="downloads:page.uninstallInfo"
                    components={{
                      agentBold: <b />,
                      notPackageBold: <b />,
                      installCmd: <code>curl … | bash</code>,
                      uninstallCmd: <code>{`apt/dnf/zypper remove ${release?.linux_package || DEFAULT_LINUX_PACKAGE}`}</code>,
                      extCmd: <code>.deb/.rpm</code>,
                    }}
                  />
                </div>
                {viewerAsset && (
                  <Command label={t('downloads:page.clientViewerLabel', { distro: t(d.label) })}>
                    <CodeBlock code={uninstallHint(d, release?.linux_package).replace(/<file>/g, viewerAsset.name)} />
                  </Command>
                )}
                <Command label={t('downloads:page.agentUninstallLabel')}><CodeBlock code={AGENT_UNINSTALL_LINUX} /></Command>
              </>
            )}
            {tab.id === 'windows' && (
              <>
                <Row label={t('downloads:page.viewerUninstallWindows')} />
                <Command label={t('downloads:page.agentUninstallLabelWindows')}><CodeBlock code={AGENT_UNINSTALL_WINDOWS} /></Command>
              </>
            )}
            {tab.id === 'android' && <Row label={t('downloads:page.uninstallAndroid')} />}
            {tab.id === 'macos' && <Row label={t('downloads:page.uninstallMac')} />}
          </Group>

          {tab.hasDeploy && (
            <Group title={t('downloads:page.agentArgsTitle')} note={t('downloads:page.agentArgsSubtitle')}>
              {AGENT_ARGS.map(a => (
                <div key={a.flag} style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 16px', padding: '9px 16px' }}>
                  <code style={{ flex: '0 0 170px', fontSize: 12 }}>{a.flag}</code>
                  <span style={{ flex: '1 1 260px', color: 'var(--text-2)' }}>{t(a.meaning)}</span>
                </div>
              ))}
            </Group>
          )}

          <p style={{ color: 'var(--text-2)' }}>{t('downloads:page.webViewerTitle')}: {t('downloads:page.webViewerSubtitle')}</p>
        </>
      )}
    </div>
  );
}
