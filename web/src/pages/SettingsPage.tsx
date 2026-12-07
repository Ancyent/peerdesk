import { useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, applyTheme, getStoredTheme, setStoredTheme } from '@pd/ui';
import type { Theme } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api } from '../api/client';
import { localizeError } from '../api/errors';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES } from '../i18n/languages';
import { TOOLBAR_POSITIONS, toToolbarPosition, type ToolbarPosition } from '../lib/toolbarPosition';

// Defined at module level — NOT inside SettingsPage — to avoid focus loss on re-render
const inp: CSSProperties = {
  padding: '8px 12px', fontSize: 13, border: '1px solid var(--border-dim)',
  borderRadius: 6, width: '100%', boxSizing: 'border-box',
  background: 'var(--bg-hover)', color: 'var(--text-1)',
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ border: '1px solid var(--border-dim)', borderRadius: 10, padding: 20, marginBottom: 16, background: 'var(--bg-surface)' }}>
      <h3 style={{ margin: '0 0 14px', fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>{title}</h3>
      {children}
    </div>
  );
}

export function SettingsPage() {
  const { t, i18n } = useTranslation(['settings', 'common']);
  const { user, accessToken, updateUser } = useAuth();
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confPw, setConfPw] = useState('');
  const [profileMsg, setProfileMsg] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [profileErr, setProfileErr] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [theme, setTheme] = useState<Theme>(() => getStoredTheme());
  const [toolbarErr, setToolbarErr] = useState('');
  const toolbarPosition = toToolbarPosition(user?.toolbar_position);

  // Stored on the user, not in this browser, so it follows them to any
  // browser they sign in from. Applied at once (an open session moves its
  // controls straight away) and rolled back if the server refuses it.
  const chooseToolbarPosition = async (next: ToolbarPosition) => {
    if (!accessToken || next === toolbarPosition) return;
    const previous = user?.toolbar_position ?? null;
    setToolbarErr('');
    updateUser({ toolbar_position: next });
    try {
      await api.users.update(accessToken, { toolbar_position: next });
    } catch (e) {
      updateUser({ toolbar_position: previous });
      setToolbarErr(localizeError(e));
    }
  };

  // Applied immediately and persisted; there is no server round-trip because a
  // theme is per-device, unlike the language preference below it.
  const chooseTheme = (next: Theme) => {
    setTheme(next);
    setStoredTheme(next);
    applyTheme(next);
  };

  const saveProfile = async () => {
    if (!accessToken) return;
    setProfileMsg(''); setProfileErr('');
    try {
      await api.users.update(accessToken, { name, email });
      setProfileMsg(t('settings:profile.saved')); setTimeout(() => setProfileMsg(''), 2500);
    } catch (e) { setProfileErr(localizeError(e)); }
  };

  const changePw = async () => {
    if (!accessToken) return;
    setPwMsg(''); setPwErr('');
    if (newPw !== confPw) { setPwErr(t('settings:password.mismatch')); return; }
    if (newPw.length < 8) { setPwErr(t('settings:password.tooShort')); return; }
    try {
      await api.users.changePassword(accessToken, curPw, newPw);
      setPwMsg(t('settings:password.changed')); setCurPw(''); setNewPw(''); setConfPw('');
      setTimeout(() => setPwMsg(''), 2500);
    } catch (e) { setPwErr(localizeError(e)); }
  };

  return (
    <div style={{ padding: '24px', maxWidth: 500, minHeight: '100%' }}>
      <h2 style={{ margin: '0 0 20px', fontSize: 18, fontWeight: 700, color: 'var(--text-1)' }}>{t('settings:title')}</h2>
      <Section title={t('settings:theme.title')}>
        <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 8 }}>{t('settings:theme.label')}</label>
        <div role="radiogroup" aria-label={t('settings:theme.label')} style={{ display: 'flex', gap: 8 }}>
          {(['system', 'light', 'dark'] as const).map(opt => (
            <Button
              key={opt}
              variant={theme === opt ? 'primary' : 'secondary'}
              onClick={() => chooseTheme(opt)}
              style={{ fontSize: 13, padding: '8px 14px' }}
            >
              {t(`settings:theme.${opt}`)}
            </Button>
          ))}
        </div>
      </Section>
      <Section title={t('settings:language.title')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>{t('settings:language.label')}</label>
            <select
              style={inp}
              value={i18n.language.split('-')[0]}
              onChange={e => {
                const value = e.target.value;
                i18n.changeLanguage(value);
                // Best-effort server sync: the UI has already switched language
                // (visible immediately), so a failure here only means the
                // preference won't be remembered on the next login elsewhere.
                if (accessToken) api.users.update(accessToken, { language: value }).catch(() => {});
              }}
            >
              {SUPPORTED_LANGUAGES.map(lng => (
                <option key={lng} value={lng}>{LANGUAGE_NAMES[lng]}</option>
              ))}
            </select>
          </div>
        </div>
      </Section>
      <Section title={t('settings:toolbar.title')}>
        <label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 8 }}>{t('settings:toolbar.label')}</label>
        <div role="radiogroup" aria-label={t('settings:toolbar.label')} data-testid="toolbar-position" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {TOOLBAR_POSITIONS.map(opt => (
            <Button
              key={opt}
              variant={toolbarPosition === opt ? 'primary' : 'secondary'}
              aria-pressed={toolbarPosition === opt}
              onClick={() => { void chooseToolbarPosition(opt); }}
              style={{ fontSize: 13, padding: '8px 14px' }}
            >
              {t(`settings:toolbar.${opt}`)}
            </Button>
          ))}
        </div>
        <p style={{ fontSize: 11, color: 'var(--text-3)', margin: '8px 0 0' }}>{t('settings:toolbar.help')}</p>
        {toolbarErr && <p style={{ color: 'var(--red)', fontSize: 12, margin: '8px 0 0' }}>{toolbarErr}</p>}
      </Section>
      <Section title={t('settings:profile.title')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div><label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>{t('settings:profile.name')}</label><input style={inp} value={name} onChange={e => setName(e.target.value)} /></div>
          <div><label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>{t('settings:profile.email')}</label><input style={inp} type="email" value={email} onChange={e => setEmail(e.target.value)} /></div>
          {profileErr && <p style={{ color: 'var(--red)', fontSize: 12, margin: 0 }}>{profileErr}</p>}
          {profileMsg && <p style={{ color: 'var(--green)', fontSize: 12, margin: 0 }}>{profileMsg}</p>}
          <Button onClick={saveProfile} style={{ fontSize: 13 }}>{t('common:save')}</Button>
        </div>
      </Section>
      <Section title={t('settings:password.title')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div><label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>{t('settings:password.current')}</label><input style={inp} type="password" value={curPw} onChange={e => setCurPw(e.target.value)} /></div>
          <div><label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>{t('settings:password.new')}</label><input style={inp} type="password" value={newPw} onChange={e => setNewPw(e.target.value)} /></div>
          <div><label style={{ fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 4 }}>{t('settings:password.confirm')}</label><input style={inp} type="password" value={confPw} onChange={e => setConfPw(e.target.value)} /></div>
          {pwErr && <p style={{ color: 'var(--red)', fontSize: 12, margin: 0 }}>{pwErr}</p>}
          {pwMsg && <p style={{ color: 'var(--green)', fontSize: 12, margin: 0 }}>{pwMsg}</p>}
          <Button onClick={changePw} style={{ fontSize: 13 }}>{t('settings:password.submit')}</Button>
        </div>
      </Section>
    </div>
  );
}
