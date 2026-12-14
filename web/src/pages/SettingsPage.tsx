import { useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Group, InlineError, Input, Row, applyTheme, getStoredTheme, setStoredTheme, useNotify } from '@pd/ui';
import type { Theme } from '@pd/ui';
import { useAuth } from '../auth/useAuth';
import { api } from '../api/client';
import { localizeError } from '../api/errors';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES } from '../i18n/languages';
import { TOOLBAR_POSITIONS, VIDEO_FORMATS, VIDEO_FORMAT_KEY, toToolbarPosition, toVideoFormat, type ToolbarPosition, type VideoFormat } from '@pd/viewer';
import { PageHeader } from '../components/PageHeader';

/** One of a few, in a row of its own, that behaves as one radio group: only
 *  the chosen one is a tab stop, and the arrow keys move the choice, as they do
 *  in a native radio group. */
function RadioRow<T extends string>({ label, note, options, value, onChange, optionLabel, testId }: {
  label: string;
  note?: ReactNode;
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
    <Row label={<span id={labelId}>{label}</span>} note={note}>
      <div role="radiogroup" data-pd-seg aria-labelledby={labelId} data-testid={testId} style={{ flexWrap: 'wrap' }}>
        {options.map((opt, i) => (
          <button
            key={opt} ref={el => { refs.current[i] = el; }} type="button"
            role="radio" aria-checked={value === opt} tabIndex={value === opt ? 0 : -1}
            onClick={() => onChange(opt)} onKeyDown={e => onKeyDown(e, i)}
          >
            {optionLabel(opt)}
          </button>
        ))}
      </div>
    </Row>
  );
}

/** A few fields and the button that saves them together. */
function FormCard({ title, error, action, onSubmit, children }: {
  title: string; error: string; action: string; onSubmit: () => void; children: ReactNode;
}) {
  return (
    <Group title={title}>
      <form onSubmit={e => { e.preventDefault(); onSubmit(); }} style={{ display: 'grid', justifyItems: 'start', gap: 14, padding: 16 }}>
        <div style={{ display: 'grid', gap: 12, width: 'min(400px, 100%)' }}>{children}</div>
        <InlineError size={13}>{error}</InlineError>
        <Button type="submit">{action}</Button>
      </form>
    </Group>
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
  const [videoFormat, setVideoFormat] = useState<VideoFormat>(() => toVideoFormat(localStorage.getItem(VIDEO_FORMAT_KEY)));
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
    <div data-pd-page>
      <PageHeader title={t('settings:title')} />
      <Group title={t('settings:theme.title')}>
        <RadioRow
          label={t('settings:theme.label')}
          options={THEMES}
          value={theme}
          onChange={chooseTheme}
          optionLabel={opt => t(`settings:theme.${opt}`)}
          testId="theme-choice"
        />
        <Row label={<label htmlFor={languageField}>{t('settings:language.label')}</label>}>
          <select
            id={languageField}
            data-pd-select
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
        </Row>
      </Group>
      <Group title={t('settings:toolbar.title')}>
        <RadioRow
          label={t('settings:toolbar.label')}
          note={t('settings:toolbar.help')}
          options={TOOLBAR_POSITIONS}
          value={toolbarPosition}
          onChange={next => { void chooseToolbarPosition(next); }}
          optionLabel={opt => t(`settings:toolbar.${opt}`)}
          testId="toolbar-position"
        />
        {toolbarErr && <div style={{ padding: '10px 16px' }}><InlineError size={13}>{toolbarErr}</InlineError></div>}
        <RadioRow
          label={t('settings:toolbar.codec')}
          note={t('settings:toolbar.codecHelp')}
          options={VIDEO_FORMATS}
          value={videoFormat}
          onChange={(next) => { setVideoFormat(next); localStorage.setItem(VIDEO_FORMAT_KEY, next); }}
          optionLabel={opt => (opt === 'h264' ? 'H.264' : t('settings:toolbar.auto'))}
          testId="video-format"
        />
      </Group>
      <FormCard title={t('settings:profile.title')} error={profileErr} action={t('common:save')} onSubmit={() => void saveProfile()}>
        <Input label={t('settings:profile.name')} value={name} onChange={setName} autoComplete="name" />
        <Input label={t('settings:profile.email')} type="email" value={email} onChange={setEmail} autoComplete="email" />
      </FormCard>
      <FormCard title={t('settings:password.title')} error={pwErr} action={t('settings:password.submit')} onSubmit={() => void changePw()}>
        <Input label={t('settings:password.current')} type="password" value={curPw} onChange={setCurPw} autoComplete="current-password" />
        <Input label={t('settings:password.new')} type="password" value={newPw} onChange={setNewPw} autoComplete="new-password" />
        <Input label={t('settings:password.confirm')} type="password" value={confPw} onChange={setConfPw} autoComplete="new-password" />
      </FormCard>
    </div>
  );
}
