// web/src/components/CodeBlock.tsx
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ROW_BUTTON } from '@pd/ui';
import { copyText } from '../lib/clipboard';

/** A command to paste in a terminal. */
export function CodeBlock({ code, empty }: { code: string; empty?: string }) {
  const { t } = useTranslation('viewer');
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const ok = await copyText(code);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '8px 8px 8px 12px', background: 'var(--bg-hover)', borderRadius: 10 }}>
      {code
        ? <code style={{ flex: 1, minWidth: 0, padding: '5px 0', fontSize: 12, lineHeight: 1.6, color: 'var(--text-1)', overflowWrap: 'anywhere' }}>{code}</code>
        : <span style={{ flex: 1, padding: '5px 0', color: 'var(--text-2)' }}>{empty ?? '—'}</span>}
      {code && (
        <Button variant="secondary" onClick={() => void copy()} style={{ ...ROW_BUTTON, flex: 'none', background: 'var(--bg-surface)' }}>
          {copied ? t('viewer:codeBlock.copied') : t('viewer:codeBlock.copy')}
        </Button>
      )}
    </div>
  );
}
