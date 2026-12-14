import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { TwoFactorRequiredError, WrongCodeError } from '../auth/twoFactor';
import { localizeError } from '../api/errors';
import { AuthFrame, FootLink } from '../components/AuthFrame';

interface Props {
  onGoRegister: () => void;
}

export function LoginPage({ onGoRegister }: Props) {
  const { t } = useTranslation('auth');
  const { login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  /** Shown once the server has asked for it. */
  const [askCode, setAskCode] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // The code is the one thing left to type, and again after a wrong one.
  const codeBox = useRef<HTMLDivElement>(null);
  useEffect(() => { if (askCode && !loading && !code) codeBox.current?.querySelector('input')?.focus(); }, [askCode, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const signIn = async () => {
    setError('');
    setLoading(true);
    try {
      await login(email, password, remember, askCode ? code.replace(/\s/g, '') : '');
    } catch (e) {
      if (e instanceof TwoFactorRequiredError) { setAskCode(true); return; }
      if (e instanceof WrongCodeError) setCode('');
      setError(e instanceof WrongCodeError ? t('auth:login.codeWrong') : localizeError(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthFrame
      title={t('auth:login.subtitle')} error={error} onSubmit={() => void signIn()}
      foot={<>{t('auth:login.noAccount')} <FootLink onClick={onGoRegister}>{t('auth:login.registerLink')}</FootLink></>}
    >
      {/* Another account may not want a code at all. */}
      <Input type="email" label={t('auth:fields.email')} value={email} onChange={v => { setEmail(v); setAskCode(false); setCode(''); }} autoComplete="email" />
      <Input type="password" label={t('auth:fields.password')} value={password} onChange={setPassword} autoComplete="current-password" />
      {askCode && (
        <div ref={codeBox} style={{ display: 'grid', gap: 6 }}>
          <p role="status" style={{ margin: 0, fontSize: 13, color: 'var(--text-2)' }}>{t('auth:login.codeNeeded')}</p>
          <Input label={t('auth:login.code')} value={code} onChange={setCode} autoComplete="one-time-code" />
        </div>
      )}
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
        <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
        {t('auth:login.rememberMe')}
      </label>
      {/* The kit Input takes no `required`, so the button waits for the fields
          instead of the browser's own validation. */}
      <Button type="submit" loading={loading} disabled={!email || !password || (askCode && !code.trim())}>
        {t('auth:login.submit')}
      </Button>
    </AuthFrame>
  );
}
