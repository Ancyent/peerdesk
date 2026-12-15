import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listen } from '@tauri-apps/api/event';
import { Button, Group, Modal } from '@pd/ui';
import { useSettingsContext } from '../context/AppContext';
import { MacPermissionRows } from './MacPermissionRows';
import { macHolds, useMacPermissions } from './macPermissions';

/** `mac-held-back` in src-tauri/src/lib.rs: someone asked to connect while
 *  macOS held back what they need. */
interface Attempt {
  name?: string | null;
  remote_ip: string;
  /** Without the screen, turned down; otherwise they can only watch. */
  refused: boolean;
}

/** Says what macOS has not allowed yet, with the way to allow it: when the app
 *  opens, and again whenever someone tries to connect meanwhile. Gone once
 *  macOS allows what the settings need. */
export function MacPermissionAlert() {
  const { t } = useTranslation('home');
  const titleId = useId();
  const mac = useMacPermissions();
  const { settings } = useSettingsContext();
  const incoming = settings.access_mode !== 'no_incoming';
  const holds = incoming && macHolds(mac, settings.access_mode === 'full');
  // Closed with Later: back only for the next one who tries to connect.
  const [later, setLater] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    listen<Attempt>('mac-held-back', (e) => { setAttempt(e.payload); setLater(false); })
      .then((u) => { if (gone) u(); else unlisten = u; })
      .catch(() => {});
    return () => { gone = true; unlisten?.(); };
  }, []);

  useEffect(() => { if (!holds) setAttempt(null); }, [holds]);

  if (!mac || !holds || later) return null;
  const who = attempt ? (attempt.name?.trim() || attempt.remote_ip) : null;
  return (
    <Modal open onClose={() => setLater(true)} labelledBy={titleId} width={520} initialFocus="dialog">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13, lineHeight: 1.45 }}>
        <h2 id={titleId} style={{ margin: 0, fontSize: 17, fontWeight: 650 }}>
          {who ? t('home:mac.attemptTitle', { name: who }) : t('home:mac.alertTitle')}
        </h2>
        <p style={{ margin: 0, color: 'var(--text-2)' }}>
          {t(attempt ? (attempt.refused ? 'home:mac.attemptRefused' : 'home:mac.attemptWatch') : 'home:mac.alertNote')}
        </p>
        <Group><MacPermissionRows now={mac} /></Group>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button variant="secondary" onClick={() => setLater(true)}>{t('home:mac.later')}</Button>
        </div>
      </div>
    </Modal>
  );
}
