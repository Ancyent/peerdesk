import { useEffect, useId, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { invoke } from '@tauri-apps/api/core';
import { Button, useNotify } from '@pd/ui';
import { useAgentContext, useSettingsContext } from '../../context/AppContext';
import { useConfirmPasswordReset } from '../../settings/OwnPassword';
import { formatPeerId } from '@pd/viewer';
import type { AppSettings } from '../../types';
import type { MacPermissions } from '../../host/macPermissions';
import { endVisitorSession, formatDuration, useNow, type Visitor } from '../../host/visitor';
import { CopyButton } from '../CopyButton';
import { Icon } from '@pd/machines';

const ICON_BUTTON: CSSProperties = { width: 28, height: 28 };
const WIDE: CSSProperties = { display: 'flex', width: '100%' };
const SHOW_KEY = 'pd_show_password';

const readShown = () => {
  try { return localStorage.getItem(SHOW_KEY) !== '0'; } catch { return true; }
};

interface Props {
  /** Null while unknown; see useServerReachable. */
  serverReachable: boolean | null;
  /** Who is connected here now. */
  visitor: Visitor | null;
  /** What macOS allows; null on other systems. */
  mac?: MacPermissions | null;
  /** The main area shows the details of this panel. */
  open: boolean;
  onDetails: () => void;
}

type Tone = 'ok' | 'warn' | 'bad' | 'idle';
const TONE_COLOR: Record<Tone, string> = {
  ok: 'var(--green)', warn: 'var(--yellow)', bad: 'var(--red)', idle: 'var(--text-3)',
};

function ServerLine({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <div
      data-tone={tone}
      style={{
        display: 'flex', alignItems: 'baseline', gap: 7, paddingTop: 8, fontSize: 12,
        borderTop: '1px solid var(--border-dim)',
        color: tone === 'warn' || tone === 'bad' ? TONE_COLOR[tone] : 'var(--text-2)',
      }}
    >
      <span aria-hidden style={{ flex: 'none', width: 8, height: 8, borderRadius: '50%', background: TONE_COLOR[tone] }} />
      <span style={{ overflowWrap: 'anywhere' }}>{children}</span>
    </div>
  );
}

/** Everything someone else needs to reach this machine, and whether they can:
 *  ID, password, access level and the state of the server connection. */
export function ThisMachinePanel({ serverReachable, visitor, mac = null, open, onDetails }: Props) {
  const { t } = useTranslation(['home', 'notify']);
  const { notify } = useNotify();
  const accessId = useId();
  const { status, loading, start, refresh } = useAgentContext();
  const { settings, updateSetting } = useSettingsContext();
  const [shown, setShown] = useState(readShown);
  const [resetting, setResetting] = useState(false);
  // The password reset_password just returned, until the next status carries it.
  const [fresh, setFresh] = useState<string | null>(null);
  const confirmReset = useConfirmPasswordReset(status);
  const now = useNow(visitor !== null);

  useEffect(() => { setFresh(null); }, [status.password, status.own_password]);

  // Windows: the installed PeerDesk service hosts this machine; the app only
  // shows its identity. The password is the administrator's, so no reset.
  const managed = status.managed_by_service;
  const password = fresh ?? status.password;
  // Both work: only the temporary one is shown, and only it is made anew here.
  const keepOwn = status.own_password === true && status.both_passwords;
  const accessOff = !managed && settings.access_mode === 'no_incoming';

  // What is set here is not what they get while macOS says otherwise.
  const held = managed || accessOff || !mac ? null
    : !mac.screen ? t('home:mac.cannotSee') : !mac.control && settings.access_mode === 'full' ? t(mac.reopen ? 'home:mac.reopenFirst' : 'home:mac.onlyWatch') : null;

  const toggleShown = () => {
    setShown(!shown);
    try { localStorage.setItem(SHOW_KEY, shown ? '0' : '1'); } catch { /* not remembered */ }
  };

  const resetPassword = async () => {
    if (!keepOwn && !(await confirmReset())) return;
    setResetting(true);
    try {
      // reset_password restarts the host itself, so it re-registers with the
      // new password (the server drops the old one).
      setFresh(await invoke<string>('reset_password', { keepOwn }));
      refresh();
    } catch (e) {
      notify.error(t('notify:passwordResetFailed'), { detail: String(e) });
    } finally {
      setResetting(false);
    }
  };

  const header = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-1)' }}>
      <Icon name="screen" size={18} />
      <h2 style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{t('home:thisDevice.title')}</h2>
      <button type="button" data-pd-link style={{ marginRight: -6 }} aria-pressed={open} onClick={onDetails}>{t('home:thisDevice.details')}</button>
    </div>
  );

  const live = visitor && (
    <div data-pd-visitor>
      <span style={{ display: 'flex', flex: 'none', color: 'var(--accent)' }}><Icon name="person" size={18} /></span>
      <span title={`${visitor.name ?? ''} ${visitor.remote_ip}`.trim()}>
        <strong style={{ fontWeight: 600, color: 'var(--text-1)' }}>{visitor.name ?? t('home:visitor.now')}</strong>
        <small style={{ fontSize: 12, color: 'var(--text-2)' }}>
          {t('home:visitor.for', { time: formatDuration(now - visitor.since, t) })}
        </small>
      </span>
      <Button
        variant="danger" style={{ padding: '5px 11px', fontSize: 13 }}
        onClick={() => { endVisitorSession().catch(e => notify.error(t('notify:endSessionFailed'), { detail: String(e) })); }}
      >
        {t('home:visitor.end')}
      </Button>
    </div>
  );

  // Before anything about the server: a host that is not running cannot be
  // reached however well the server answers. A rejected one has stopped itself,
  // and Start is how it asks again once the administrator changed their mind.
  if (!managed && !status.running) {
    return (
      <section data-pd-panel aria-label={t('home:thisDevice.title')}>
        {header}
        <p style={{ color: 'var(--text-2)' }}>{t('home:thisDevice.notRunning')}</p>
        <Button onClick={start} loading={loading} style={{ width: '100%' }}>{t('home:thisDevice.start')}</Button>
        {status.approval_status === 'denied' && <ServerLine tone="bad">{t('home:server.denied')}</ServerLine>}
      </section>
    );
  }

  const host = status.server_url?.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const serverLine = status.approval_status === 'denied'
    ? <ServerLine tone="bad">{t('home:server.denied')}</ServerLine>
    : serverReachable === false
      ? <ServerLine tone="bad">{t('home:server.down', { host })}</ServerLine>
      : status.approval_status === 'pending'
        ? <ServerLine tone="warn">{t('home:server.pending')}</ServerLine>
        : !host
          ? <ServerLine tone="idle">{t('home:server.none')}</ServerLine>
          : serverReachable === null
            ? <ServerLine tone="idle">{t('home:server.checking', { host })}</ServerLine>
            : <ServerLine tone="ok">{t('home:server.connected', { host })}</ServerLine>;

  return (
    <section data-pd-panel aria-label={t('home:thisDevice.title')}>
      {header}

      {status.peer_id && (
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{t('home:thisDevice.id')}</div>
          <div style={{ fontSize: 22, fontWeight: 600, lineHeight: 1.25, color: 'var(--text-1)', fontVariantNumeric: 'tabular-nums', userSelect: 'text' }}>
            {formatPeerId(status.peer_id)}
          </div>
        </div>
      )}

      {managed ? (
        <>
          <p style={{ color: 'var(--text-2)' }}>{t('home:serviceManaged')}</p>
          {managed === 'stopped' && <p style={{ color: 'var(--yellow)' }}>{t('home:serviceStopped')}</p>}
        </>
      ) : accessOff ? (
        <p style={{ color: 'var(--text-2)' }}>{t('home:thisDevice.accessOff')}</p>
      ) : (
        <>
          <div>
            <div style={{ fontSize: 12, color: 'var(--text-3)' }}>
              {password ? t('home:thisDevice.temporaryPassword') : t('home:thisDevice.password')}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', minHeight: 28 }}>
              {password ? (
                <span style={{ flex: 1, minWidth: 0, fontSize: 17, fontWeight: 600, letterSpacing: '0.03em', color: 'var(--text-1)', overflowWrap: 'anywhere', userSelect: 'text' }}>
                  {shown ? password : '•'.repeat(password.length)}
                </span>
              ) : (
                <span style={{ flex: 1, color: 'var(--text-2)' }}>{t('home:thisDevice.passwordHidden')}</span>
              )}
              {password && (
                <Button
                  variant="icon" onClick={toggleShown} style={ICON_BUTTON}
                  title={shown ? t('home:thisDevice.hide') : t('home:thisDevice.show')}
                  aria-label={shown ? t('home:thisDevice.hide') : t('home:thisDevice.show')}
                >
                  <Icon name={shown ? 'eyeOff' : 'eye'} size={16} />
                </Button>
              )}
              <Button
                variant="icon" onClick={resetPassword} loading={resetting} style={{ ...ICON_BUTTON, marginRight: -6 }}
                title={t('home:thisDevice.newPassword')} aria-label={t('home:thisDevice.newPassword')}
              >
                <Icon name="refresh" size={16} />
              </Button>
            </div>
            {password && keepOwn && <div style={{ fontSize: 12, color: 'var(--text-2)' }}>{t('home:thisDevice.ownToo')}</div>}
          </div>
          {status.peer_id && (
            <CopyButton
              text={password
                ? t('home:thisDevice.invite', { id: formatPeerId(status.peer_id), password })
                : formatPeerId(status.peer_id)}
              label={password ? t('home:thisDevice.copyBoth') : t('home:thisDevice.copyId')}
              wrapStyle={WIDE}
              style={{ flex: 1, padding: '7px 12px', fontSize: 13 }}
            >
              <Icon name="copy" size={15} />
              {password ? t('home:thisDevice.copyBoth') : t('home:thisDevice.copyId')}
            </CopyButton>
          )}
        </>
      )}

      {/* A host setting, like the permission toggles: the service does not read it. */}
      {!managed && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <label htmlFor={accessId} style={{ flex: 1, color: 'var(--text-2)' }}>{t('home:thisDevice.access')}</label>
          <select
            id={accessId} data-pd-select value={settings.access_mode}
            onChange={e => updateSetting('access_mode', e.target.value as AppSettings['access_mode'])}
          >
            <option value="full">{t('home:access.full')}</option>
            <option value="view_only">{t('home:access.viewOnly')}</option>
            <option value="no_incoming">{t('home:access.none')}</option>
          </select>
        </div>
      )}

      {held && (
        <button type="button" data-pd-held onClick={onDetails}>
          <Icon name="alert" size={16} /><span>{held}</span>
        </button>
      )}

      {live}

      {/* With the service stopped, the line above already says why nobody can
          connect; a server that answers would only contradict it. */}
      {managed !== 'stopped' && serverLine}
    </section>
  );
}
