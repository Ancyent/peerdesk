import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { Button, Input, useNotify } from '@pd/ui';
import { useAgentContext } from '../context/AppContext';
import { LogPanel } from '../components/LogPanel';
import { SectionTitle } from '../components/SectionTitle';
import { StatusPill, approvalTone } from '../components/StatusPill';

export function NetworkSettings() {
  const { status, start } = useAgentContext();
  const { t } = useTranslation('settings');
  const { notify } = useNotify();
  const [serverUrl, setServerUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  // The server URL the agent runs with, or the one last applied from here.
  // Null until the first status poll reports it.
  const [savedUrl, setSavedUrl] = useState<string | null>(null);
  const syncedRef = useRef(false);

  // Sync server URL once, after the first async status poll returns
  useEffect(() => {
    if (!syncedRef.current && status.server_url !== null) {
      syncedRef.current = true;
      setServerUrl(status.server_url ?? '');
      setSavedUrl(status.server_url ?? '');
    }
  }, [status.server_url]);

  const applyUrl = async (url: string): Promise<boolean> => {
    try {
      await invoke('apply_config_link', { url });
      notify.success(t('settings:network.toastApplied'));
      // apply_config_link stops the agent; restart it so it registers with
      // the new server/key.
      setTimeout(() => { start(); }, 1500);
      return true;
    } catch (e) {
      notify.error(t('settings:network.toastError', { message: String(e) }));
      return false;
    }
  };

  const applyFields = async () => {
    const url = `peerdesk://setup?server=${encodeURIComponent(serverUrl)}&api_key=${encodeURIComponent(apiKey)}`;
    if (await applyUrl(url)) {
      // Now saved: the key goes back to "saved, not shown".
      setSavedUrl(serverUrl);
      setApiKey('');
    }
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.startsWith('peerdesk://')) {
        notify.error(t('settings:network.toastNoConfigLink'));
        return;
      }
      await applyUrl(text);
    } catch (e) {
      notify.error(t('settings:network.toastError', { message: String(e) }));
    }
  };

  // Edits here are lost when another settings page is opened, so say when
  // there are some. The saved key is never shown, so any typed key is a
  // pending change; the URL is one once it differs from the saved URL.
  const dirty = savedUrl !== null && (serverUrl !== savedUrl || apiKey !== '');

  return (
    <div style={{ padding: '20px 24px', position: 'relative' }}>
      <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-1)', marginBottom: 20 }}>{t('settings:network.title')}</div>

      <div style={{ marginBottom: 20 }}>
        <SectionTitle>{t('settings:network.sectionServer')}</SectionTitle>
        <div style={{ marginBottom: 10 }}>
          <Input
            label={t('settings:network.serverUrlLabel')}
            value={serverUrl}
            onChange={setServerUrl}
            placeholder="https://api.example.com"
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, marginBottom: 10 }}>
          <div style={{ flex: 1 }}>
            <Input
              label={t('settings:network.apiKeyLabel')}
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              onChange={setApiKey}
              autoComplete="off"
              placeholder={status.approval_status !== 'standalone' && !apiKey ? t('settings:network.apiKeyPlaceholderSaved') : 'pd_••••••••••••••••'}
            />
          </div>
          <Button variant="secondary" onClick={() => setShowKey(v => !v)}>
            {showKey ? t('settings:network.hideKey') : t('settings:network.showKey')}
          </Button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="secondary" onClick={handlePaste}>
            {t('settings:network.pasteConfigLink')}
          </Button>
          <Button onClick={applyFields}>
            {t('settings:network.applyReconnect')}
          </Button>
          {dirty && (
            <span data-testid="network-unsaved" style={{ fontSize: 11, color: 'var(--yellow)' }}>
              {t('settings:network.unsavedChanges')}
            </span>
          )}
        </div>
      </div>

      <div>
        <SectionTitle>{t('settings:network.sectionConnectionStatus')}</SectionTitle>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid var(--border-dim)' }}>
          <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{t('settings:network.statusLabel')}</div>
          <StatusPill tone={approvalTone(status.approval_status)} dot>
            {t('settings:network.status.' + status.approval_status)}
          </StatusPill>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0' }}>
          <div style={{ fontSize: 12, color: 'var(--text-1)' }}>{t('settings:network.peerIdLabel')}</div>
          <div style={{ fontSize: 12, color: 'var(--accent)', fontFamily: 'monospace' }}>
            {status.peer_id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3')}
          </div>
        </div>
      </div>

      <LogPanel />
    </div>
  );
}
