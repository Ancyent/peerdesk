import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@pd/ui';
import { formatPeerId } from '@pd/viewer';
import { Icon } from '../components/home/Icon';
import { MachineState } from '../components/home/MachineState';
import { ServerDown } from '../components/home/ServerDown';
import { formatQuery, missingDigits } from '../machines/list';
import { useHomeList } from '../machines/useHomeList';
import type { Session, SessionStart } from '../types';
import { useUpdate } from '../update/UpdateManager';
import { MachineSheet } from './MachineSheet';

interface Props {
  /** Those still running. */
  sessions: Session[];
  nameOf: (peerId: string) => string;
  onConnect: (peerId: string, start?: SessionStart) => void;
  onReturn: (peerId: string) => void;
  onEnd: (peerId: string) => void;
  onSignIn: () => void;
  onSettings: () => void;
}

export function PhoneHome({ sessions, nameOf, onConnect, onReturn, onEnd, onSignIn, onSettings }: Props) {
  const { t } = useTranslation(['home', 'app']);
  const home = useHomeList(onConnect);
  const { query, target, visible } = home;
  const { available } = useUpdate();
  const [openId, setOpenId] = useState<string | null>(null);
  const opened = home.rows.find(r => r.peerId === openId);
  const missing = missingDigits(query);
  const isOpen = (id: string) => sessions.some(s => s.id === id);

  return (
    <div data-pd-phone-page>
      <header data-pd-phone-head>
        <h1 tabIndex={-1}>{t('home:phone.title')}</h1>
        <button type="button" data-pd-tap aria-label={t('app:tabbar.settings')} onClick={onSettings}>
          <Icon name="settings" size={24} />
          {available && <i data-pd-phone-dot />}
        </button>
      </header>

      <form onSubmit={e => { e.preventDefault(); if (target) home.connect(target.peerId); }}>
        <div data-pd-find>
          <Icon name="search" size={22} />
          <input
            aria-label={t('home:connect.label')} placeholder={t('home:phone.placeholder')}
            value={query} onChange={e => home.setQuery(formatQuery(e.target.value))}
            autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go"
          />
          {target && <Button type="submit">{t('home:connect.button')}</Button>}
        </div>
      </form>

      <div data-pd-chips role="group" aria-label={t('home:phone.show')}>
        {[...home.scopes, ...home.places].map(e => (
          <button key={e.scope} type="button" aria-pressed={!home.searching && e.scope === home.scope} onClick={() => { home.setQuery(''); home.pick(e.scope); }}>
            {e.label}
          </button>
        ))}
      </div>

      <main>
        {home.down && <ServerDown onRetry={home.retry} />}

        {sessions.length > 0 && !home.searching && (
          <section data-pd-phone-open aria-label={t('home:phone.sessions')}>
            <h2>{t('home:phone.sessions')}</h2>
            {sessions.map(s => (
              <div key={s.id}>
                <button type="button" data-pd-phone-row onClick={() => onReturn(s.id)}>
                  <Icon name="screen" size={26} />
                  <span><strong>{nameOf(s.id)}</strong><small>{t('home:phone.return')}</small></span>
                </button>
                <button type="button" data-pd-tap data-danger aria-label={t('home:phone.end', { name: nameOf(s.id) })} onClick={() => onEnd(s.id)}>
                  <Icon name="close" size={22} />
                </button>
              </div>
            ))}
          </section>
        )}

        {!home.server
          ? (
            <div data-pd-phone-card>
              <strong>{t('home:phone.server')}</strong>
              <p>{t('home:phone.serverNote')}</p>
              <Button onClick={onSignIn}>{t('home:phone.setServer')}</Button>
            </div>
          )
          : (
            <>
              {visible.length > 0
                ? (
                  <div role="list" aria-label={home.title}>
                    {visible.map(row => (
                      <div role="listitem" key={row.peerId}>
                        <button
                          type="button" data-pd-phone-row
                          // Signed out there is nothing to show about it but the way in.
                          onClick={() => (home.signedIn ? setOpenId(row.peerId) : home.connect(row.peerId))}
                        >
                          <Icon name="screen" size={26} />
                          <span>
                            <strong>{row.name ?? formatPeerId(row.peerId)}</strong>
                            {row.name && <small>{row.place ?? formatPeerId(row.peerId)}</small>}
                          </span>
                          <MachineState row={row} stale={home.stale} />
                        </button>
                      </div>
                    ))}
                  </div>
                )
                : missing ? <p data-pd-phone-hint role="status">{t('home:connect.missingDigits', { n: missing })}</p> : home.empty()}

              {!home.signedIn && (
                <div data-pd-phone-card>
                  <strong>{t('home:account.why')}</strong>
                  <p>{t('home:account.whyNote')}</p>
                  <Button onClick={onSignIn}>{t('home:account.signIn')}</Button>
                </div>
              )}
            </>
          )}
      </main>

      {opened && (
        <MachineSheet
          key={opened.peerId} row={opened} stale={home.stale} open={isOpen(opened.peerId)}
          onClose={() => setOpenId(null)}
          onConnect={start => {
            setOpenId(null);
            if (isOpen(opened.peerId)) onReturn(opened.peerId);
            else home.connect(opened.peerId, start);
          }}
        />
      )}
    </div>
  );
}
