import type { ReactNode } from 'react';
import type { T } from '../viewer/t';
import { missingDigits } from './list';

export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div style={{ padding: '24px 18px', textAlign: 'center', borderRadius: 'var(--radius)', background: 'var(--bg-hover)' }}>
      <p style={{ fontWeight: 600, color: 'var(--text-1)' }}>{title}</p>
      {children && <div style={{ color: 'var(--text-2)' }}>{children}</div>}
    </div>
  );
}

/** Why there is nothing to show, and what to do about it. */
export function ListEmpty({ t, query, scope, loading, failed }: {
  t: T; query: string; scope: string; loading: boolean; failed: boolean;
}) {
  if (query.trim() !== '') {
    const missing = missingDigits(query);
    if (missing === 0) return <Notice title={t('home:empty.unknownId')}>{t('home:empty.unknownIdNote')}</Notice>;
    if (missing) return <Notice title={t('home:empty.partialId')}>{t('home:empty.partialIdNote')}</Notice>;
    return <Notice title={t('home:empty.noMatch')}>{t('home:empty.noMatchNote')}</Notice>;
  }
  if (loading) return <Notice title={t('home:empty.loading')} />;
  if (failed) return <Notice title={t('home:empty.failed')}>{t('home:empty.failedNote')}</Notice>;
  if (scope === 'online') return <Notice title={t('home:empty.noneOnline')} />;
  if (scope === 'recent') return <Notice title={t('home:empty.noRecent')}>{t('home:empty.noRecentNote')}</Notice>;
  if (scope.startsWith('place:')) return <Notice title={t('home:empty.nonePlace')} />;
  return <Notice title={t('home:empty.noMachines')}>{t('home:empty.noMachinesNote')}</Notice>;
}
