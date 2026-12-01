import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Input, Button, InlineError } from '@pd/ui';
import { TwoFactorRequiredError } from './api';

interface Props {
  onSignIn: (email: string, password: string) => Promise<void>;
  onCancel: () => void;
}

/** Shown only when the user tries to connect out and no one has signed in
 *  yet — never at startup. The machine keeps hosting the whole time this is
 *  open; closing it (Cancel/Esc/overlay) just abandons the pending connect,
 *  it does not touch hosting in any way. */
export function LoginModal({ onSignIn, onCancel }: Props) {
  const { t } = useTranslation('auth');
  const titleId = useId();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await onSignIn(email, password);
    } catch (e) {
      // One message for every credential failure: distinguishing "no such
      // account" from "wrong password" tells an attacker which emails exist.
      // Two-factor is different: the password was right, and saying so is
      // the only way the user learns why it did not work.
      setError(e instanceof TwoFactorRequiredError
        ? t('auth:login.twoFactorUnsupported')
        : t('auth:login.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onCancel} labelledBy={titleId}>
      <form onSubmit={submit}>
        <h2 id={titleId} style={{ margin: '0 0 10px', fontSize: 16, fontWeight: 700, color: 'var(--pd-sys-text-1, #e6edf3)' }}>
          {t('auth:login.title')}
        </h2>
        <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--pd-sys-text-2, #b3bdca)', lineHeight: 1.5 }}>
          {t('auth:login.why')}
        </p>
        <div style={{ display: 'grid', gap: 10 }}>
          <Input
            type="email"
            value={email}
            onChange={setEmail}
            placeholder={t('auth:login.email')}
            autoComplete="email"
            disabled={busy}
          />
          <Input
            type="password"
            value={password}
            onChange={setPassword}
            placeholder={t('auth:login.password')}
            autoComplete="current-password"
            disabled={busy}
          />
        </div>
        <div style={{ marginTop: 10 }}>
          <InlineError>{error}</InlineError>
        </div>
        <p style={{ margin: '12px 0 0', fontSize: 12, color: 'var(--pd-sys-text-3, #8b949e)', lineHeight: 1.5 }}>
          {t('auth:login.twoFactorUnsupported')}
        </p>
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
