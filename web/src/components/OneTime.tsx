import { useState, type ReactNode } from 'react';
import { Button, ROW_BUTTON } from '@pd/ui';
import { Icon } from '@pd/machines';
import { copyText } from '../lib/clipboard';

/** Something just made that is worth copying before leaving: an invitation
 *  link, a key. */
export function OneTime({ title, label, value, copy, copied, dismiss, onDismiss, children }: {
  title: string;
  /** Names the value for someone who cannot see it. */
  label: string;
  value: string;
  copy: string; copied: string; dismiss: string;
  onDismiss: () => void;
  children?: ReactNode;
}) {
  const [done, setDone] = useState(false);
  const take = async () => {
    if (!(await copyText(value))) return;
    setDone(true);
    setTimeout(() => setDone(false), 2000);
  };
  return (
    <section role="status" style={{ display: 'grid', gap: 12, padding: 16, background: 'var(--green-bg)', borderRadius: 12 }}>
      <p style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
        <span style={{ display: 'flex', color: 'var(--green)' }}><Icon name="check" /></span>{title}
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <code aria-label={label} style={{
          flex: '1 1 260px', minWidth: 0, padding: '8px 12px', fontSize: 13, overflowWrap: 'anywhere', userSelect: 'all',
          color: 'var(--text-1)', background: 'var(--bg-surface)', borderRadius: 8,
        }}>
          {value}
        </code>
        <Button onClick={() => void take()} style={ROW_BUTTON}>{done ? copied : copy}</Button>
        <Button variant="secondary" onClick={onDismiss} style={ROW_BUTTON}>{dismiss}</Button>
      </div>
      {children && <p style={{ color: 'var(--text-2)' }}>{children}</p>}
    </section>
  );
}
