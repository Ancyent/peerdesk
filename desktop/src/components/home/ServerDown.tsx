import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { Icon } from './Icon';

export function ServerDown({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation('home');
  return (
    <div role="status" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '12px 16px', borderRadius: 'var(--radius)', background: 'var(--red-bg)' }}>
      <span style={{ display: 'flex', color: 'var(--red)' }}><Icon name="alert" size={20} /></span>
      <span style={{ flex: '1 1 260px' }}>
        <span style={{ display: 'block', fontWeight: 600, color: 'var(--text-1)' }}>{t('home:down.title')}</span>
        <span style={{ color: 'var(--text-2)' }}>{t('home:down.note')}</span>
      </span>
      <Button variant="secondary" onClick={onRetry} style={{ padding: '8px 13px', fontSize: 13 }}>{t('home:down.retry')}</Button>
    </div>
  );
}
