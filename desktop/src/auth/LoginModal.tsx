import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Input, Button, InlineError } from '@pd/ui';
import { TwoFactorRequiredError, WrongCodeError } from './api';
import { canHost } from '../lib/platform';
import { ServerForm } from '../phone/ServerForm';
import { serverName, usePhoneServer } from '../phone/server';

interface Props {
  onSignIn: (email: string, password: string, code: string) => Promise<void>;
  onCancel: () => void;
}

/** Shown only when the user tries to connect out and no one has signed in
 *  yet, or asks for it: never at startup. The machine keeps hosting the whole
 *  time this is open; closing it (Cancel/Esc/overlay) just abandons the pending
 *  connect, it does not touch hosting in any way. */
export function LoginModal({ onSignIn, onCancel }: Props) {
  const { t } = useTranslation('auth');
  const titleId = useId();
  const emailId = useId();
  const passwordId = useId();
  const codeId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Only the code stands between the user and signing in: take them there.
  const [codeTries, setCodeTries] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  // A phone is told its server here; a computer has it from its setup.
  const server = usePhoneServer();
  const [asksServer, setAsksServer] = useState(!canHost && !server);

  useEffect(() => {
    if (codeTries > 0 && !busy) form.current?.querySelector<HTMLInputElement>('[autocomplete="one-time-code"]')?.focus();
  }, [codeTries, busy]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      await onSignIn(email, password, code);
    } catch (e) {
      // One message for every credential failure: distinguishing "no such
      // account" from "wrong password" tells an attacker which emails exist.
      if (e instanceof TwoFactorRequiredError || e instanceof WrongCodeError) {
        setCode('');
        setCodeTries(n => n + 1);
        if (e instanceof WrongCodeError) setError(t('auth:login.codeWrong'));
      } else {
        // No answer at all is not about the password either.
        setError(t(e instanceof TypeError ? 'auth:login.unreachable' : 'auth:login.failed'));
      }
    } finally {
      setBusy(false);
    }
  }

  if (asksServer) {
    return (
      <Modal key="server" open onClose={onCancel} labelledBy={titleId}>
        <ServerForm titleId={titleId} onDone={() => setAsksServer(false)} onCancel={onCancel} />
      </Modal>
    );
  }

  return (
    <Modal key="account" open onClose={onCancel} labelledBy={titleId}>
      <form onSubmit={submit} ref={form}>
        <h2 id={titleId} style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 700, color: 'var(--pd-sys-text-1, #e6edf3)' }}>
          {t('auth:login.title')}
        </h2>
        <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--pd-sys-text-2, #b3bdca)', lineHeight: 1.5 }}>
          {t(canHost ? 'auth:login.why' : 'auth:login.whyPhone')}
        </p>
        <div style={{ display: 'grid', gap: 12 }}>
          <Input id={emailId} label={t('auth:login.email')} type="email" value={email} onChange={setEmail} autoComplete="email" disabled={busy} />
          <Input id={passwordId} label={t('auth:login.password')} type="password" value={password} onChange={setPassword} autoComplete="current-password" disabled={busy} />
          {/* Only for an account that uses one, which the server says once the
              password was right. */}
          {codeTries > 0 && (
            <>
              <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--pd-sys-text-2, #b3bdca)', lineHeight: 1.5 }}>
                {t('auth:login.codeNeeded')}
              </p>
              <Input
                id={codeId} label={t('auth:login.code')} value={code}
                // People paste it as "123 456".
                onChange={v => setCode(v.replace(/\D/g, '').slice(0, 6))}
                autoComplete="one-time-code" disabled={busy}
              />
            </>
          )}
        </div>
        <div style={{ marginTop: 10 }}>
          <InlineError>{error}</InlineError>
        </div>
        {!canHost && server && (
          <p data-pd-login-server>
            {t('auth:server.current', { host: serverName(server) })}
            <Button variant="ghost" onClick={() => setAsksServer(true)} disabled={busy}>{t('auth:server.change')}</Button>
          </p>
        )}
        <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
          {/* Esc and the overlay still reach onCancel while a request is in
              flight — this only stops the one obvious way to click through
              a request the button itself cannot actually stop. */}
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy} style={{ flex: 1 }}>
            {t('auth:login.cancel')}
          </Button>
          <Button type="submit" variant="primary" loading={busy} style={{ flex: 1 }}>
            {t('auth:login.submit')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
