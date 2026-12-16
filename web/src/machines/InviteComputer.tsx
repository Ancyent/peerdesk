import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Input, Modal, useSegmentedStyles } from '@pd/ui';
import { placementFor, type PickerNode } from '@pd/machines';
import { api, type RegistrationTokenOut } from '../api/client';
import { localizeError } from '../api/errors';
import { useAuth } from '../auth/useAuth';
import { TreePicker } from '../components/TreePicker';
import { joinUrl } from '../setup/setupLink';

const DAYS = [1, 7] as const;
const small = { margin: 0, fontSize: 13, color: 'var(--text-2)', lineHeight: 1.5 } as const;

/** A link to send to someone whose computer should join this account: they
 *  open it, install PeerDesk and are done, without typing a server or a key. */
export function InviteComputer() {
  const { t, i18n } = useTranslation('machines');
  const { accessToken } = useAuth();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [place, setPlace] = useState<PickerNode | null>(null);
  const [days, setDays] = useState<1 | 7>(7);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<RegistrationTokenOut | null>(null);
  const [copied, setCopied] = useState(false);
  useSegmentedStyles();

  const close = () => { setOpen(false); setMade(null); setName(''); setPlace(null); setError(null); setCopied(false); };
  const make = async () => {
    if (!accessToken) return;
    setBusy(true);
    setError(null);
    try {
      setMade(await api.tokens.create(accessToken, {
        ...(place ? placementFor(place) : {}),
        ...(name.trim() ? { name: name.trim() } : {}),
        valid_days: days,
      }));
    } catch (e) {
      setError(localizeError(e));
    } finally {
      setBusy(false);
    }
  };
  const link = made ? joinUrl(window.location.origin, made.token) : '';
  const copy = () => { navigator.clipboard.writeText(link).then(() => setCopied(true), () => setCopied(false)); };
  const until = made ? new Date(made.expires_at).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) : '';

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} style={{ padding: '8px 14px', fontSize: 13 }}>
        {t('machines:invite.button')}
      </Button>
      <Modal open={open} onClose={close} labelledBy={titleId} width={440}>
        <div style={{ display: 'grid', gap: 14 }}>
          <h2 id={titleId} style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>{t('machines:invite.title')}</h2>
          {!made ? (
            <>
              <p style={small}>{t('machines:invite.intro')}</p>
              <Input label={t('machines:invite.name')} value={name} onChange={setName}
                placeholder={t('machines:invite.namePlaceholder')} autoComplete="off" />
              <div style={{ display: 'grid', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 500 }}>{t('machines:invite.where')}</span>
                <TreePicker value={place} onChange={setPlace} disabled={!accessToken} />
              </div>
              <div style={{ display: 'grid', gap: 6 }}>
                <span style={{ fontSize: 13, fontWeight: 500 }}>{t('machines:invite.lasts')}</span>
                <div data-pd-seg role="group" aria-label={t('machines:invite.lasts')} style={{ width: 'fit-content' }}>
                  {DAYS.map(d => (
                    <button key={d} type="button" aria-pressed={d === days} onClick={() => setDays(d)}>
                      {t('machines:invite.days', { count: d })}
                    </button>
                  ))}
                </div>
              </div>
              <InlineError>{error}</InlineError>
              <div style={{ display: 'flex', gap: 10 }}>
                <Button variant="secondary" onClick={close} style={{ flex: 1 }}>{t('machines:invite.cancel')}</Button>
                <Button onClick={() => void make()} loading={busy} disabled={!accessToken} style={{ flex: 1 }}>{t('machines:invite.make')}</Button>
              </div>
            </>
          ) : (
            <>
              <p style={small}>{t('machines:invite.send')}</p>
              <input data-pd-input readOnly value={link} aria-label={t('machines:invite.link')}
                onFocus={e => e.currentTarget.select()} style={{ width: '100%', boxSizing: 'border-box', fontFamily: 'var(--font-mono, monospace)', fontSize: 13 }} />
              <p style={small}>{t('machines:invite.once', { until })}</p>
              <div style={{ display: 'flex', gap: 10 }}>
                <Button variant="secondary" onClick={() => { setMade(null); setCopied(false); }} style={{ flex: 1 }}>{t('machines:invite.another')}</Button>
                <Button onClick={copy} style={{ flex: 1 }}>{copied ? t('machines:invite.copied') : t('machines:invite.copy')}</Button>
              </div>
            </>
          )}
        </div>
      </Modal>
    </>
  );
}
