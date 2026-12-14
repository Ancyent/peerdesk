import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { localizeError } from '../api/errors';
import { AuthFrame, FootLink } from '../components/AuthFrame';

interface Props {
  onGoLogin: () => void;
}

export function RegisterPage({ onGoLogin }: Props) {
  const { t } = useTranslation('auth');
  const { register } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const create = async () => {
    setError('');
    setLoading(true);
    try {
      await register(email, name, password, true);
    } catch (err) {
      setError(localizeError(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame
      title={t('auth:register.subtitle')} error={error} onSubmit={() => void create()}
      foot={<>{t('auth:register.haveAccount')} <FootLink onClick={onGoLogin}>{t('auth:register.signInLink')}</FootLink></>}
    >
      <Input label={t('auth:fields.fullName')} value={name} onChange={setName} autoComplete="name" />
      <Input type="email" label={t('auth:fields.email')} value={email} onChange={setEmail} autoComplete="email" />
      <Input type="password" label={t('auth:fields.passwordMin')} value={password} onChange={setPassword} autoComplete="new-password" />
      {/* The kit Input takes no `required` or `minLength`, so the button
          waits for a complete form instead of the browser's validation. */}
      <Button type="submit" loading={loading} disabled={!name || !email || password.length < 8}>
        {t('auth:register.submit')}
      </Button>
    </AuthFrame>
  );
}
