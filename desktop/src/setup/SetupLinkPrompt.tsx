import { useEffect, useId, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useTranslation } from 'react-i18next';
import { Button, Modal, useNotify } from '@pd/ui';
import { useAgentContext } from '../context/AppContext';
import { serverName } from '../phone/server';
import { readSetupLink, type SetupLink } from './setupLink';

/** A setup link opened from a browser waits in the app (setup_link.rs) until
 *  the person says yes here: a web page can open a link, only they decide
 *  which server this computer joins. */
export function SetupLinkPrompt() {
  const { t } = useTranslation('app');
  const { notify } = useNotify();
  const { status, start } = useAgentContext();
  const titleId = useId();
  const [link, setLink] = useState<SetupLink | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    let stop: (() => void) | undefined;
    const take = () => {
      invoke<string | null>('take_setup_link').then(url => {
        if (gone || typeof url !== 'string' || !url) return;
        const read = readSetupLink(url);
        if (read) setLink(read);
        else notify.error(t('app:setupLink.refused'));
      }).catch(() => {});
    };
    listen('setup-link', take)
      .then((unlisten) => { if (gone) unlisten(); else stop = unlisten; })
      .catch(() => {});
    // One that started the app came before anything listened.
    take();
    return () => { gone = true; stop?.(); };
  }, [notify, t]);

  if (!link) return null;
  const name = serverName(link.server);
  const now = status.server_url ? serverName(status.server_url) : null;
  const leaving = now !== null && now !== name;

  const join = async () => {
    setBusy(true);
    try {
      await invoke('apply_config_link', { url: link.link });
      notify.success(t('app:setupLink.joined', { server: name }));
      setLink(null);
      // apply_config_link stops the host; it starts again with the new server.
      setTimeout(() => { void start(); }, 1500);
    } catch (e) {
      notify.error(t('app:setupLink.failed'), { detail: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={() => { if (!busy) setLink(null); }} labelledBy={titleId} width={440}>
      <div style={{ display: 'grid', gap: 12 }}>
        <h2 id={titleId} style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{t('app:setupLink.title')}</h2>
        <p style={{ margin: 0, lineHeight: 1.5 }}>{t('app:setupLink.body', { server: name })}</p>
        {leaving && (
          <p role="alert" style={{ margin: 0, lineHeight: 1.5, color: 'var(--yellow)' }}>
            {t('app:setupLink.leaving', { current: now })}
          </p>
        )}
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-2)', lineHeight: 1.5 }}>{t('app:setupLink.notYou')}</p>
        <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
          <Button variant="secondary" onClick={() => setLink(null)} disabled={busy} style={{ flex: 1 }}>{t('app:setupLink.cancel')}</Button>
          <Button onClick={() => void join()} loading={busy} style={{ flex: 1 }}>{t('app:setupLink.join')}</Button>
        </div>
      </div>
    </Modal>
  );
}
