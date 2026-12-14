import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TransferState } from '../hooks/useFileTransfer';

interface Props {
  transfer: TransferState | null;
  onSendFile: (file: File) => void;
  /** Screen edge to span. The viewer moves it to the top while the session
   *  controls are docked to the bottom, so the two do not cover each other. */
  edge?: 'top' | 'bottom';
}

export function FileTransferBar({ transfer, onSendFile, edge = 'bottom' }: Props) {
  const { t } = useTranslation('viewer');
  const inputRef = useRef<HTMLInputElement>(null);
  const pct = transfer ? Math.round((transfer.sent / transfer.size) * 100) : 0;

  return (
    <div data-testid="file-transfer-bar" style={{
      position: 'fixed', [edge]: 0, left: 0, right: 0,
      background: 'rgba(0,0,0,0.85)', color: '#fff',
      padding: '8px 16px', display: 'flex', alignItems: 'center', gap: 12,
      fontFamily: 'system-ui, sans-serif', fontSize: 13, zIndex: 20,
    }}>
      <input ref={inputRef} type="file" style={{ display: 'none' }}
        onChange={e => {
          const f = e.target.files?.[0];
          if (f) onSendFile(f);
          e.target.value = '';
        }}
      />
      <button
        onClick={() => inputRef.current?.click()}
        style={{ padding: '5px 14px', borderRadius: 5, background: 'var(--accent)',
          border: 'none', color: '#fff', cursor: 'pointer', fontWeight: 500 }}
      >
        {t('viewer:fileTransfer.sendFile')}
      </button>

      {transfer && (
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
              {transfer.name}
            </span>
            <span style={{ marginLeft: 8, color: '#9ca3af', flexShrink: 0 }}>
              {transfer.status === 'sending' && `${pct}%`}
              {transfer.status === 'done' && <span style={{ color: '#22c55e' }}>&#10003; {t('viewer:fileTransfer.sent')}</span>}
              {transfer.status === 'error' && <span style={{ color: '#ef4444' }} title={transfer.reason}>{transfer.empty ? t('viewer:fileTransfer.empty') : t('viewer:fileTransfer.failed') + (transfer.reason ? `: ${transfer.reason}` : '')}</span>}
            </span>
          </div>
          {transfer.status === 'sending' && (
            <div style={{ background: '#374151', borderRadius: 2, height: 4 }}>
              <div style={{
                background: 'var(--accent)', height: '100%', borderRadius: 2,
                width: `${pct}%`, transition: 'width 0.15s',
              }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
