import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { formatPeerId } from '@pd/viewer';
import { formatQuery, missingDigits, type ConnectTarget } from '../../machines/list';
import { Icon } from './Icon';

interface Props {
  query: string;
  onQuery: (q: string) => void;
  target: ConnectTarget | null;
  /** How many rows the query matches. */
  matches: number;
  signedIn: boolean;
  onConnect: (peerId: string) => void;
}

/** One field for both ways of saying which machine: its name or its ID. The
 *  line under it always says what Enter will do. */
export function ConnectBar({ query, onQuery, target, matches, signedIn, onConnect }: Props) {
  const { t } = useTranslation('home');
  const hintId = useId();
  const missing = missingDigits(query);

  const hint = !query.trim()
    ? (signedIn ? t('home:connect.hint') : t('home:connect.hintSignedOut'))
    : target
      ? t('home:connect.pressEnter', { name: target.name ?? formatPeerId(target.peerId) })
      : matches > 0
        ? t('home:connect.matchOffline')
        : missing
          ? t('home:connect.missingDigits', { n: missing })
          : t('home:connect.noMatch');

  return (
    <form onSubmit={e => { e.preventDefault(); if (target) onConnect(target.peerId); }}>
      <div data-pd-find>
        <Icon name="search" size={19} />
        <input
          aria-label={t('home:connect.label')}
          aria-describedby={hintId}
          placeholder={t('home:connect.placeholder')}
          value={query}
          onChange={e => onQuery(formatQuery(e.target.value))}
          onKeyDown={e => { if (e.key === 'Escape') onQuery(''); }}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="submit" disabled={!target} style={{ padding: '11px 18px', fontSize: 13 }}>{t('home:connect.button')}</Button>
      </div>
      <p id={hintId} aria-live="polite" style={{ padding: '8px 2px 0', color: 'var(--text-3)' }}>{hint}</p>
    </form>
  );
}
