import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import type { Session } from '../types';

interface Props {
  sessions: Session[];
  /** What a session's tab is called. */
  nameOf: (id: string) => string;
  activeTab: string;
  onTabSelect: (tab: string) => void;
  onTabClose: (id: string) => void;
  onSettings: () => void;
}

export function TabBar({ sessions, nameOf, activeTab, onTabSelect, onTabClose, onSettings }: Props) {
  const { t } = useTranslation('app');
  const tabStyle = (id: string): CSSProperties => ({
    background: 'none',
    border: 'none',
    borderBottom: activeTab === id ? '2px solid var(--accent)' : '2px solid transparent',
    color: activeTab === id ? 'var(--accent)' : 'var(--text-2)',
    padding: '8px 14px',
    fontSize: 12,
    cursor: 'pointer',
    fontWeight: 500,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    whiteSpace: 'nowrap',
    flexShrink: 0,
  });

  return (
    <div style={{ background: 'var(--bg-surface)', padding: '0 8px', display: 'flex', alignItems: 'center', borderBottom: '1px solid var(--border-dim)', flexShrink: 0, overflowX: 'auto' }}>
      <button style={tabStyle('home')} onClick={() => onTabSelect('home')}>
        {t('app:tabbar.home')}
      </button>

      {sessions.map(s => (
        <div
          key={s.id}
          role="tab"
          tabIndex={0}
          onClick={() => onTabSelect(s.id)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') onTabSelect(s.id); }}
          style={tabStyle(s.id)}
        >
          {nameOf(s.id)}
          <button
            type="button"
            onClick={e => { e.stopPropagation(); onTabClose(s.id); }}
            style={{ background: 'none', border: 'none', opacity: 0.5, fontSize: 14, lineHeight: 1, cursor: 'pointer', padding: 0 }}
            aria-label={t('app:tabbar.closeSession', { id: nameOf(s.id) })}
          >
            ×
          </button>
        </div>
      ))}

      <Button
        variant="icon"
        disabled
        title={t('app:tabbar.sessionsHint')}
        aria-label={t('app:tabbar.sessionsHint')}
        style={{ fontSize: 13, color: 'var(--text-3)' }}
      >
        +
      </Button>

      <div style={{ flex: 1 }} />

      <Button
        variant="icon"
        onClick={onSettings}
        title={t('app:tabbar.settings')}
        aria-label={t('app:tabbar.settings')}
        style={{ fontSize: 16, color: 'var(--text-3)', flexShrink: 0 }}
      >
        <span aria-hidden>⚙</span>
      </Button>
    </div>
  );
}
