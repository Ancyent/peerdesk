import { useTranslation } from 'react-i18next';
import { Button, InlineError } from '@pd/ui';
import { Icon } from '@pd/machines';

/** Something went wrong on this page, until it is read and closed. */
export function ErrorBar({ children, onClose }: { children: string; onClose: () => void }) {
  const { t } = useTranslation('common');
  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
      padding: '8px 8px 8px 16px', background: 'var(--red-bg)', borderRadius: 12,
    }}>
      <InlineError size={13}>{children}</InlineError>
      <Button variant="icon" onClick={onClose} title={t('common:close')} aria-label={t('common:close')} style={{ flex: 'none', color: 'var(--red)' }}>
        <Icon name="close" size={16} />
      </Button>
    </div>
  );
}
