import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError } from '@pd/ui';
import { Icon } from '@pd/machines';
import type { TransferState } from '../hooks/useFileTransfer';

interface Props {
  /** The machine the file goes to. */
  name: string;
  transfer: TransferState | null;
  onSendFile: (file: File) => void;
  onClose: () => void;
}

/** Sends a file to the machine, one at a time; where the clipboard panel
 *  opens too. */
export function FilesPanel({ name, transfer, onSendFile, onClose }: Props) {
  const { t } = useTranslation('viewer');
  const inputRef = useRef<HTMLInputElement>(null);
  const pct = transfer && transfer.size > 0 ? Math.round((transfer.sent / transfer.size) * 100) : 0;
  const sending = transfer?.status === 'sending';

  return (
    <div
      data-testid="files-panel" role="dialog" aria-label={t('viewer:bar.files')}
      style={{
        position: 'absolute', zIndex: 30, top: 12, right: 12, display: 'grid', gap: 12,
        boxSizing: 'border-box', width: 320, maxWidth: 'calc(100% - 24px)', padding: 14, fontSize: 13, lineHeight: 1.45,
        color: 'var(--text-1)', background: 'var(--bg-surface)', border: '1px solid var(--border-dim)', borderRadius: 14,
        boxShadow: '0 18px 50px -8px rgb(0 0 0 / 0.55)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <strong style={{ flex: 1, fontWeight: 600 }}>{t('viewer:bar.files')}</strong>
        <Button variant="icon" onClick={onClose} title={t('viewer:fileTransfer.close')} aria-label={t('viewer:fileTransfer.close')} style={{ width: 28, height: 28 }}>
          <Icon name="close" size={15} />
        </Button>
      </div>
      <p style={{ margin: 0, color: 'var(--text-2)' }}>{t('viewer:fileTransfer.note', { name })}</p>
      <input
        ref={inputRef} type="file" style={{ display: 'none' }}
        onChange={e => {
          const f = e.target.files?.[0];
          if (f) onSendFile(f);
          e.target.value = '';
        }}
      />
      <Button onClick={() => inputRef.current?.click()} disabled={sending}>{t('viewer:fileTransfer.choose')}</Button>

      {transfer && (
        <div role="status" style={{ display: 'grid', gap: 6 }}>
          <div style={{ display: 'flex', gap: 10 }}>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{transfer.name}</span>
            {sending && <span style={{ color: 'var(--text-2)' }}>{pct}%</span>}
            {transfer.status === 'done' && <span style={{ color: 'var(--green)' }}>{t('viewer:fileTransfer.sent')}</span>}
          </div>
          {sending && (
            <div style={{ height: 4, overflow: 'hidden', background: 'var(--bg-hover)', borderRadius: 2 }}>
              <div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent)', transition: 'width 150ms' }} />
            </div>
          )}
          {transfer.status === 'error' && (
            <InlineError size={13}>{transfer.empty ? t('viewer:fileTransfer.empty') : t('viewer:fileTransfer.failed') + (transfer.reason ? `: ${transfer.reason}` : '')}</InlineError>
          )}
        </div>
      )}
    </div>
  );
}
