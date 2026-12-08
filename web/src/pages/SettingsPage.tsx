import { useId, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, InlineError, Input, applyTheme, getStoredTheme, setStoredTheme, useNotify } from '@pd/ui';
import type { Theme } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api } from '../api/client';
import { localizeError } from '../api/errors';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES } from '../i18n/languages';
import { TOOLBAR_POSITIONS, toToolbarPosition, type ToolbarPosition } from '../lib/toolbarPosition';
import { PageHeader } from '../components/PageHeader';

// Defined at module level — NOT inside SettingsPage — to avoid focus loss on re-render
const inp: CSSProperties = {
  padding: '8px 12px', fontSize: 13, border: '1px solid var(--border-dim)',
  borderRadius: 6, width: '100%', boxSizing: 'border-box',
  background: 'var(--bg-hover)', color: 'var(--text-1)',
};
const fieldLabel: CSSProperties = { fontSize: 12, color: 'var(--text-2)', display: 'block', marginBottom: 8 };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ border: '1px solid var(--border-dim)', borderRadius: 10, padding: 20, marginBottom: 16, background: 'var(--bg-surface)' }}>
      <h3 style={{ margin: '0 0 14px', fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>{title}</h3>
      {children}
    </div>
  );
}

/** A row of buttons that behaves as one radio group: each option is a
 *  role="radio" with aria-checked, only the chosen one is a tab stop, and the
 *  arrow keys move the choice, as they do in a native radio group. The kit's
 *  Button takes no role or aria-checked, so the options are drawn here in its
 *  primary and secondary skins. */
function SegmentedRadio<T extends string>({ label, options, value, onChange, optionLabel, testId }: {
  label: string;
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
  optionLabel: (opt: T) => string;
  testId?: string;
}) {
  const labelId = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1
      : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = (i + step + options.length) % options.length;
    refs.current[next]?.focus();
    onChange(options[next]);
  };

  return (
    <>
      <span id={labelId} style={fieldLabel}>{label}</span>
      <div role="radiogroup" aria-labelledby={labelId} data-testid={testId} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {options.map((opt, i) => {
          const checked = value === opt;
          return (
            <button
              key={opt}
              ref={el => { refs.current[i] = el; }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              onClick={() => onChange(opt)}
              onKeyDown={e => onKeyDown(e, i)}
              style={{
                font: 'inherit', fontSize: 13, fontWeight: 550, lineHeight: 1,
                padding: '8px 14px', borderRadius: 9, cursor: 'pointer',
                border: '1px solid', borderColor: checked ? 'transparent' : 'var(--border-dim)',
                background: checked ? 'var(--accent)' : 'var(--bg-hover)',
                color: checked ? 'var(--accent-ink)' : 'var(--text-1)',
                transition: 'background-color 140ms ease-out, border-color 140ms ease-out',
              }}
            >
              {optionLabel(opt)}
            </button>
          );
        })}
      </div>
    </>
  );
}

const THEMES = ['system', 'light', 'dark'] as const;

export function SettingsPage() {
  const { t, i18n } = useTranslation(['settings', 'common']);
  const { user, accessToken, updateUser } = useAuth();
  const { notify } = useNotify();
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confPw, setConfPw] = useState('');
  const [profileErr, setProfileErr] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [theme, setTheme] = useState<Theme>(() => getStoredTheme());
  const [toolbarErr, setToolbarErr] = useState('');
  const toolbarPosition = toToolbarPosition(user?.toolbar_position);
  const languageField = useId();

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
    setProfileErr('');
    try {
      await api.users.update(accessToken, { name, email });
      notify.success(t('settings:profile.saved'));
    } catch (e) { setProfileErr(localizeError(e)); }
  };

  const changePw = async () => {
    if (!accessToken) return;
    setPwErr('');
    if (newPw !== confPw) { setPwErr(t('settings:password.mismatch')); return; }
    if (newPw.length < 8) { setPwErr(t('settings:password.tooShort')); return; }
    try {
      await api.users.changePassword(accessToken, curPw, newPw);
      notify.success(t('settings:password.changed'));
      setCurPw(''); setNewPw(''); setConfPw('');
    } catch (e) { setPwErr(localizeError(e)); }
  };

  return (
    <div style={{ padding: '20px 24px', maxWidth: 500, minHeight: '100%' }}>
      <PageHeader title={t('settings:title')} />
      <Section title={t('settings:theme.title')}>
        <SegmentedRadio
          label={t('settings:theme.label')}
          options={THEMES}
          value={theme}
          onChange={chooseTheme}
          optionLabel={opt => t(`settings:theme.${opt}`)}
          testId="theme-choice"
        />
      </Section>
      <Section title={t('settings:language.title')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div>
            <label htmlFor={languageField} style={{ ...fieldLabel, marginBottom: 4 }}>{t('settings:language.label')}</label>
            <select
              id={languageField}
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
        <SegmentedRadio
          label={t('settings:toolbar.label')}
          options={TOOLBAR_POSITIONS}
          value={toolbarPosition}
          onChange={next => { void chooseToolbarPosition(next); }}
          optionLabel={opt => t(`settings:toolbar.${opt}`)}
          testId="toolbar-position"
        />
        <p style={{ fontSize: 11, color: 'var(--text-3)', margin: '8px 0 0' }}>{t('settings:toolbar.help')}</p>
        {toolbarErr && <div style={{ marginTop: 8 }}><InlineError size={12}>{toolbarErr}</InlineError></div>}
      </Section>
      <Section title={t('settings:profile.title')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input label={t('settings:profile.name')} value={name} onChange={setName} autoComplete="name" />
          <Input label={t('settings:profile.email')} type="email" value={email} onChange={setEmail} autoComplete="email" />
          <InlineError size={12}>{profileErr}</InlineError>
          <Button onClick={saveProfile} style={{ fontSize: 13 }}>{t('common:save')}</Button>
        </div>
      </Section>
      <Section title={t('settings:password.title')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input label={t('settings:password.current')} type="password" value={curPw} onChange={setCurPw} autoComplete="current-password" />
          <Input label={t('settings:password.new')} type="password" value={newPw} onChange={setNewPw} autoComplete="new-password" />
          <Input label={t('settings:password.confirm')} type="password" value={confPw} onChange={setConfPw} autoComplete="new-password" />
          <InlineError size={12}>{pwErr}</InlineError>
          <Button onClick={changePw} style={{ fontSize: 13 }}>{t('settings:password.submit')}</Button>
        </div>
      </Section>
    </div>
  );
}
