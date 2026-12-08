import { useTranslation } from 'react-i18next';
import { styleOnce } from '@pd/ui';

interface RecentItemProps {
  name?: string;
  peerId: string;
  online?: boolean;
  onConnect: (peerId: string) => void;
}

/* Hover and focus in a stylesheet, not in mouse handlers. */
const CSS = `
[data-pd-recent] {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  margin: 0 0 5px;
  padding: 7px 10px;
  font: inherit;
  text-align: left;
  background: var(--bg-hover);
  border: none;
  border-radius: 6px;
  cursor: pointer;
  transition: background-color 120ms ease-out;
}
[data-pd-recent]:hover { background: var(--bg-active); }
[data-pd-recent]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  [data-pd-recent] { transition: none; }
}
`;

const fmt = (id: string) => id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');

export function RecentItem({ name, peerId, online = false, onConnect }: RecentItemProps) {
  styleOnce('pd-desktop-recent', CSS);
  const { t } = useTranslation('home');
  const id = fmt(peerId);
  const label = name ?? id;
  return (
    <button
      type="button"
      data-pd-recent
      aria-label={t('home:recent.connectTo', { id: label })}
      onClick={() => onConnect(peerId)}
    >
      <span
        aria-hidden
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          flexShrink: 0,
          background: online ? 'var(--green)' : 'var(--text-3)',
        }}
      />
      <span style={{ flex: 1, fontSize: 11, color: 'var(--text-1)' }}>{label}</span>
      <span style={{ fontSize: 10, color: 'var(--text-3)', fontFamily: 'monospace' }}>{id}</span>
    </button>
  );
}
