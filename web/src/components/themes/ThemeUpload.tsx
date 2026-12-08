import { useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { InlineError, useNotify } from '@pd/ui';
import { api, ApiError, type ThemeIssue, type ThemeUploadOut } from '../../api/client';
import { localizeError } from '../../api/errors';
import { IssueList } from './ThemeDetail';
import { formatBytes } from './themeModel';

interface Props {
  token: string | null;
  maxBytes: number;
  onUploaded: (result: ThemeUploadOut) => void;
}

/** Drop zone and file picker for a theme ZIP. A rejected theme lists its
 *  problems by file and line, exactly as the server's validator found them. */
export function ThemeUpload({ token, maxBytes, onUploaded }: Props) {
  const { t } = useTranslation('themes');
  const { notify } = useNotify();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [issues, setIssues] = useState<ThemeIssue[]>([]);

  const send = async (file: File) => {
    setError('');
    setIssues([]);
    if (!/\.zip$/i.test(file.name)) { setError(t('themes:upload.notZip')); return; }
    if (file.size > maxBytes) { setError(t('themes:upload.tooLarge', { size: formatBytes(maxBytes) })); return; }
    if (!token) return;
    setUploading(true);
    try {
      const result = await api.themes.upload(token, file, file.name);
      onUploaded(result);
    } catch (e) {
      const detail = e instanceof ApiError ? e.detail as { code?: string; issues?: ThemeIssue[] } | undefined : undefined;
      if (detail && detail.code === 'theme_rejected' && Array.isArray(detail.issues)) {
        setError(t('themes:upload.rejected'));
        setIssues(detail.issues);
      } else if (e instanceof ApiError && e.status === 413) {
        setError(t('themes:upload.tooLarge', { size: formatBytes(maxBytes) }));
      } else {
        // Quota (409), auth, network: the server's own sentence says which.
        setError(localizeError(e));
        notify.error(t('themes:upload.failed'), { detail: localizeError(e) });
      }
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !uploading) void send(file);
  };

  return (
    <div>
      <div
        data-testid="theme-dropzone"
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        aria-busy={uploading || undefined}
        style={{
          border: `1.5px dashed ${dragging ? 'var(--accent)' : 'var(--border-dim)'}`,
          background: dragging ? 'var(--bg-hover)' : 'transparent',
          borderRadius: 10, padding: '18px 16px', textAlign: 'center',
          color: 'var(--text-2)', fontSize: 13, transition: 'background 120ms, border-color 120ms',
        }}
      >
        {uploading ? t('themes:upload.uploading') : (
          <>
            {t('themes:upload.dropHint')}{' '}
            <button
              type="button"
              onClick={() => input.current?.click()}
              style={{ background: 'none', border: 'none', padding: 0, color: 'var(--accent)', cursor: 'pointer', font: 'inherit', textDecoration: 'underline' }}
            >
              {t('themes:upload.choose')}
            </button>
            <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 4 }}>
              {t('themes:upload.limit', { size: formatBytes(maxBytes) })}
            </div>
          </>
        )}
        <input
          ref={input}
          type="file"
          accept=".zip,application/zip"
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void send(f); }}
        />
      </div>
      {(error || issues.length > 0) && (
        <div style={{ marginTop: 10, border: '1px solid var(--red)', background: 'var(--red-bg)', borderRadius: 8, padding: 12 }}>
          <InlineError size={13}>{error}</InlineError>
          {issues.length > 0 && <div style={{ marginTop: 8 }}><IssueList issues={issues} /></div>}
        </div>
      )}
    </div>
  );
}
