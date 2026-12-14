import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';

const SEEN = 'pd-touch-hint';
const seen = () => { try { return localStorage.getItem(SEEN) !== null; } catch { return true; } };

/** What fingers do on the other screen, until read once. */
export function TouchHint() {
  const { t } = useTranslation('viewer');
  const [show, setShow] = useState(() => !seen());
  if (!show) return null;
  const read = () => {
    setShow(false);
    try { localStorage.setItem(SEEN, '1'); } catch { /* shown again next time */ }
  };
  return (
    <div data-pd-phone-note role="note">
      <p>{t('viewer:phone.hint')}</p>
      <Button onClick={read}>{t('viewer:phone.gotIt')}</Button>
    </div>
  );
}
