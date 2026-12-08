import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal } from '@pd/ui';
import { useUpdate } from '../update/UpdateManager';
import { DialogHeader } from './DialogHeader';

export function UpdateDialog() {
  const { t } = useTranslation(['app', 'common']);
  const { promptOpen, current, latest, notes, status, progress, install, dismiss, snooze, skip } = useUpdate();
  const titleId = useId();
  const downloading = status === 'downloading';
  const percent = Math.round(progress * 100);

  // Esc, the overlay and the close button all mean "Not now". Once the
  // download has started there is nothing to back out of, so they do nothing.
  const close = () => { if (!downloading) dismiss(); };

  return (
    <Modal open={promptOpen} onClose={close} labelledBy={titleId} width={420}>
      <DialogHeader
        titleId={titleId}
        title={t('app:updateDialog.title')}
        closeLabel={t('common:close')}
        onClose={downloading ? undefined : close}
      />
      <div style={{ fontSize: 12.5, color: 'var(--text-1)', marginBottom: 12 }}>
        {t('app:updateDialog.body', { current: current || '—', latest: latest || '—' })}
      </div>
      {notes ? (
        <pre style={{ maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          fontSize: 11, color: 'var(--text-2)', background: 'var(--bg-base)', border: '1px solid var(--border-dim)',
          borderRadius: 6, padding: 10, margin: '0 0 14px' }}>{notes}</pre>
      ) : null}
      {downloading ? (
        <div role="status">
          <div style={{ fontSize: 12, color: 'var(--text-1)', marginBottom: 8 }}>
            {percent >= 100 ? t('app:updateDialog.installing') : t('app:updateDialog.downloading', { percent })}
          </div>
          <div style={{ height: 6, background: 'var(--bg-hover)', borderRadius: 3, overflow: 'hidden' }}>
            <div style={{ width: `${percent}%`, height: '100%', background: 'var(--accent)', transition: 'width .2s' }} />
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <Button variant="ghost" onClick={skip}>{t('app:updateDialog.skip')}</Button>
          <Button variant="ghost" onClick={snooze}>{t('app:updateDialog.later')}</Button>
          <Button variant="secondary" onClick={dismiss}>{t('app:updateDialog.no')}</Button>
          <Button onClick={install}>{t('app:updateDialog.yes')}</Button>
        </div>
      )}
    </Modal>
  );
}
