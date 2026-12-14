import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Modal } from '@pd/ui';
import { useUpdate } from '../update/UpdateManager';
import { Icon } from '@pd/machines';

export function UpdateDialog() {
  const { t } = useTranslation(['app', 'common']);
  const { promptOpen, current, latest, notes, status, progress, installFailed, install, dismiss, snooze, skip } = useUpdate();
  const titleId = useId();
  const downloading = status === 'downloading';
  const percent = Math.round(progress * 100);

  // Esc and the overlay put it away until the app starts again. Once the
  // download has started there is nothing to back out of, so they do nothing.
  const close = () => { if (!downloading) dismiss(); };

  return (
    <Modal open={promptOpen} onClose={close} labelledBy={titleId} width={500} initialFocus="dialog">
      <div style={{ display: 'flex', gap: 16, fontSize: 13, lineHeight: 1.45, color: 'var(--text-2)' }}>
        <span style={{ flex: 'none', color: 'var(--accent)' }}><Icon name="refresh" size={28} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 id={titleId} style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text-1)' }}>{t('app:updateDialog.title')}</h2>
          <p style={{ margin: '4px 0 0' }}>{t('app:updateDialog.body', { current: current || '–', latest: latest || '–' })}</p>
          {notes && (
            <details style={{ marginTop: 12 }}>
              <summary style={{ cursor: 'pointer', color: 'var(--text-1)' }}>{t('app:updateDialog.notes')}</summary>
              <pre style={{ maxHeight: 180, overflow: 'auto', margin: '8px 0 0', padding: 12, font: 'inherit', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: 'var(--bg-base)', border: '1px solid var(--border-dim)', borderRadius: 8 }}>{notes}</pre>
            </details>
          )}
          {installFailed && <div style={{ marginTop: 12 }}><InlineError size={13}>{t('app:updateDialog.failed')}</InlineError></div>}
        </div>
      </div>
      {downloading ? (
        <div role="status" style={{ marginTop: 22, fontSize: 13, color: 'var(--text-1)' }}>
          <div style={{ marginBottom: 8 }}>{percent >= 100 ? t('app:updateDialog.installing') : t('app:updateDialog.downloading', { percent })}</div>
          <div style={{ height: 6, background: 'var(--bg-hover)', borderRadius: 3, overflow: 'hidden' }}>
            <div style={{ width: `${percent}%`, height: '100%', background: 'var(--accent)', transition: 'width .2s' }} />
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 24 }}>
          <Button variant="ghost" onClick={skip} style={{ marginRight: 'auto', marginLeft: -12 }}>{t('app:updateDialog.skip')}</Button>
          <Button variant="secondary" onClick={snooze}>{t('app:updateDialog.later')}</Button>
          <Button onClick={install}>{t(installFailed ? 'app:updateDialog.again' : 'app:updateDialog.yes')}</Button>
        </div>
      )}
    </Modal>
  );
}
