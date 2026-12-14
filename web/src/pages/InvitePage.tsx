import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { localizeError } from '../api/errors';
import { useAuth } from '../auth/useAuth';
import { Button, Input } from '@pd/ui';
import { AuthFrame, FootLink } from '../components/AuthFrame';

interface Props {
  token: string;
}

export function InvitePage({ token }: Props) {
  const { t } = useTranslation('invite');
  const { user, accessToken, applyTokens } = useAuth();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const accept = async () => {
    setError(null);
    setBusy(true);
    try {
      // Signed in: the membership attaches to the caller and the body's
      // email is ignored server-side -- send the access token so the server
      // recognizes them as authenticated rather than treating this as a
      // brand-new registration. Signed out: this is registration-only, see
      // the notice rendered below the form.
      const res = user
        ? await api.auth.acceptInvite({ token, email: user.email }, accessToken ?? undefined)
        : await api.auth.acceptInvite({ token, email, name, password });
      await applyTokens(res.access_token, res.refresh_token, true);
      window.location.href = '/machines';
    } catch (err) {
      // The server returns one message for expired, already-used, forged,
      // and email-mismatched invitations, so it is not an oracle for which
      // invitations exist or who was invited -- localized like any other
      // known server message (translating it adds no information the raw
      // English text didn't already carry).
      setError(localizeError(err));
    } finally {
      setBusy(false);
    }
  };

  if (user) {
    return (
      <AuthFrame title={t('invite:subtitle')} error={error} onSubmit={() => void accept()}>
        <p style={{ margin: 0, color: 'var(--text-2)' }}>
          {t('invite:signedInAsPrefix')} <strong style={{ color: 'var(--text-1)' }}>{user.email}</strong>
          {t('invite:signedInAsSuffix')}
        </p>
        <Button type="submit" loading={busy}>{t('invite:accept.submit')}</Button>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title={t('invite:subtitle')} error={error} onSubmit={() => void accept()}
      foot={
        <>
          {t('invite:haveAccountPrefix')}{' '}
          <FootLink onClick={() => { window.location.href = '/login'; }}>{t('invite:signInLink')}</FootLink>{' '}
          {t('invite:reopenLink')}
        </>
      }
    >
      <Input label={t('invite:fields.fullName')} value={name} onChange={setName} autoComplete="name" />
      <Input type="email" label={t('invite:fields.email')} value={email} onChange={setEmail} autoComplete="email" />
      <Input type="password" label={t('invite:fields.passwordMin')} value={password} onChange={setPassword} autoComplete="new-password" />
      {/* The kit Input takes no `required` or `minLength`, so the button
          waits for a complete form instead of the browser's validation. */}
      <Button type="submit" loading={busy} disabled={!name || !email || password.length < 8}>
        {t('invite:form.submit')}
      </Button>
    </AuthFrame>
  );
}
