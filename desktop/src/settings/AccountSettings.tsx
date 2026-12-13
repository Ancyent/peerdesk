import { useEffect, useId, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Button, Input, useNotify } from '@pd/ui';
import { useAuth } from '../auth/AuthContext';
import { useAgentContext } from '../context/AppContext';
import { Icon } from '../components/home/Icon';
import { canHost } from '../lib/platform';
import { Group, ROW_BUTTON, Row } from './ui';

export function AccountSettings({ onSignIn }: { onSignIn: () => void }) {
  const { status, start } = useAgentContext();
  const { user, signOut } = useAuth();
  const { t } = useTranslation('settings');
  const { notify } = useNotify();
  const urlId = useId();
  const keyId = useId();
  const [serverUrl, setServerUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  // The server this machine runs with, or the one last applied from here.
  // Null until the first status poll reports it.
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const synced = useRef(false);

  // Once: a later poll must not undo what is being typed.
  useEffect(() => {
    if (synced.current || status.server_url === null) return;
    synced.current = true;
    setServerUrl(status.server_url);
    setSavedUrl(status.server_url);
  }, [status.server_url]);

  const apply = async (url: string): Promise<boolean> => {
    setBusy(true);
    try {
      await invoke('apply_config_link', { url });
      notify.success(t('settings:account.applied'));
      // apply_config_link stops the agent; restart it so it registers with
      // the new server/key.
      setTimeout(() => { void start(); }, 1500);
      return true;
    } catch (e) {
      notify.error(t('settings:account.applyFailed'), { detail: String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    const url = `peerdesk://setup?server=${encodeURIComponent(serverUrl)}&api_key=${encodeURIComponent(apiKey)}`;
    if (!(await apply(url))) return;
    // Now saved: the key goes back to "saved, not shown".
    setSavedUrl(serverUrl);
    setApiKey('');
  };

  const paste = async () => {
    let text: string;
    try {
      text = (await navigator.clipboard.readText()).trim();
    } catch (e) {
      notify.error(t('settings:account.clipboardFailed'), { detail: String(e) });
      return;
    }
    if (!text.startsWith('peerdesk://')) { notify.error(t('settings:account.noLink')); return; }
    if (!(await apply(text))) return;
    const server = new URLSearchParams(text.slice(text.indexOf('?') + 1)).get('server');
    if (server) { setServerUrl(server); setSavedUrl(server); }
    setApiKey('');
  };

  // Edits are lost when another page is opened, so say when there are some.
  // The saved key is never shown: any typed key is a change.
  const dirty = savedUrl !== null && (serverUrl !== savedUrl || apiKey !== '');
  const host = status.server_url?.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const keySaved = status.approval_status !== 'standalone';

  return (
    <>
      <Group>
        {user ? (
          <Row strong label={user.name || user.email} note={[user.name && user.email, host && t('settings:account.signedInTo', { host })].filter(Boolean).join(' · ')}>
            <Button variant="secondary" style={ROW_BUTTON} onClick={signOut}>{t('settings:account.signOut')}</Button>
          </Row>
        ) : (
          <Row strong label={t('settings:account.signedOut')} note={t('settings:account.signedOutNote')}>
            <Button style={ROW_BUTTON} onClick={onSignIn}>{t('settings:account.signIn')}</Button>
          </Row>
        )}
      </Group>

      {/* The phone app knows its server from the start. */}
      {canHost && status.managed_by_service && (
        <Group title={t('settings:account.server')} note={t('settings:account.serverManaged')}>
          <Row label={t('settings:account.address')}><span data-pd-set-value>{status.server_url ?? '–'}</span></Row>
        </Group>
      )}
      {canHost && !status.managed_by_service && <Group title={t('settings:account.server')} note={t('settings:account.serverNote')}>
        <div data-pd-set-field>
          <label htmlFor={urlId}>{t('settings:account.address')}</label>
          <div><Input id={urlId} value={serverUrl} onChange={setServerUrl} placeholder="https://desk.example.com" /></div>
        </div>
        <div data-pd-set-field>
          <label htmlFor={keyId}>{t('settings:account.apiKey')}</label>
          <div>
            <Input
              id={keyId} type={showKey ? 'text' : 'password'} value={apiKey} onChange={setApiKey} autoComplete="off"
              placeholder={t(keySaved ? 'settings:account.keySaved' : 'settings:account.keyNone')}
            />
          </div>
          <Button
            variant="icon" onClick={() => setShowKey(v => !v)} aria-pressed={showKey}
            title={t('settings:account.showKey')} aria-label={t('settings:account.showKey')}
          >
            <Icon name={showKey ? 'eyeOff' : 'eye'} size={16} />
          </Button>
        </div>
        <Row label={dirty ? <span data-testid="network-unsaved" style={{ color: 'var(--yellow)' }}>{t('settings:account.unsaved')}</span> : ''}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginLeft: 'auto' }}>
            <Button variant="secondary" style={ROW_BUTTON} disabled={busy} onClick={paste}>{t('settings:account.pasteLink')}</Button>
            <Button style={ROW_BUTTON} loading={busy} disabled={!serverUrl.trim()} onClick={save}>{t('settings:account.save')}</Button>
          </div>
        </Row>
      </Group>}
    </>
  );
}
