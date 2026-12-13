import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Input } from '@pd/ui';
import { getPhoneServer, isPeerDeskServer, readServer, serverName, setPhoneServer } from './server';

/** Which server this phone uses, kept once one answered there. */
export function ServerForm({ titleId, onDone, onCancel }: { titleId: string; onDone: () => void; onCancel: () => void }) {
  const { t } = useTranslation('auth');
  const id = useId();
  const [typed, setTyped] = useState(() => getPhoneServer() ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const server = readServer(typed);
    if (!server) { setError(t('auth:server.invalid')); return; }
    setError(null);
    setBusy(true);
    const there = await isPeerDeskServer(server);
    setBusy(false);
    if (!there) {
      setError(server.startsWith('http:') ? t('auth:server.http') : t('auth:server.unreachable', { host: serverName(server) }));
      return;
    }
    setPhoneServer(server);
    onDone();
  };

  return (
    <form onSubmit={e => { void submit(e); }} data-pd-login>
      <h2 id={titleId}>{t('auth:server.title')}</h2>
      <p>{t('auth:server.why')}</p>
      <Input id={id} label={t('auth:server.address')} value={typed} onChange={setTyped} placeholder="desk.example.com" autoComplete="url" disabled={busy} />
      <InlineError>{error}</InlineError>
      <div data-pd-login-actions>
        <Button variant="ghost" onClick={onCancel}>{t('auth:login.cancel')}</Button>
        <Button type="submit" loading={busy} disabled={!typed.trim()}>{t('auth:server.next')}</Button>
      </div>
    </form>
  );
}
