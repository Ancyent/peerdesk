import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { LinkDrawing } from './LinkDrawing';
import { useSessionStyles } from './sessionStyles';
import type { T } from './t';
import type { SessionPhase } from './useViewerSession';
import type { Failure } from './viewerErrors';

export interface ConnectSheetProps {
  t: T;
  /** The machine's name, or its ID when the account does not know it. */
  name: string;
  phase: SessionPhase;
  /** Someone there has to accept. */
  waiting: boolean;
  failure: Failure | null;
  /** Connecting with the account's saved password, nothing typed. */
  usingSaved: boolean;
  /** The saved password was refused and forgotten. */
  savedRefused?: boolean;
  /** The password can be kept in the account. Needs an account that has this
   *  machine. */
  canRemember: boolean;
  /** When the machine was last online, ready to show; null when unknown. */
  lastSeen?: string | null;
  onConnect: (password: string, remember: boolean) => void;
  /** The same request once more. */
  onAgain: () => void;
  onClose: () => void;
  /** Offered when this account may not connect. */
  onOtherAccount?: () => void;
  /** Fields that go above the password. They name the machine, so they can be
   *  gone back to when it does not answer. */
  children?: ReactNode;
  /** Whose product this is, above the window. */
  brand?: ReactNode;
  /** Something above the password is not filled in yet. */
  incomplete?: boolean;
}

/** Everything between choosing a machine and seeing its screen: the password,
 *  the wait, and each way it can end, with what to do about it. */
export function ConnectSheet(props: ConnectSheetProps) {
  useSessionStyles();
  const { t, name, phase, failure } = props;
  const [changing, setChanging] = useState(false);
  useEffect(() => { if (phase !== 'failed') setChanging(false); }, [phase]);
  const asksPassword = phase === 'idle' || (phase === 'failed' && (changing || failure?.kind === 'wrongPassword'));
  return (
    <div data-pd-sheet-page>
      {props.brand && <div data-pd-sheet-brand>{props.brand}</div>}
      {asksPassword ? <PasswordForm {...props} />
        : phase === 'failed' && failure ? <FailureView {...props} failure={failure} onChange={() => setChanging(true)} />
          : (
            <Sheet
              drawing="trying" live takesFocus title={t('viewer:sheet.connecting', { name })}
              note={props.waiting ? t('viewer:sheet.waiting')
                : phase === 'opening' ? t('viewer:sheet.opening')
                  : props.usingSaved ? t('viewer:sheet.usingSaved') : t('viewer:sheet.checking')}
            >
              <div data-pd-sheet-actions>
                <Button variant="secondary" onClick={props.onClose}>{t('viewer:sheet.cancel')}</Button>
              </div>
            </Sheet>
          )}
    </div>
  );
}

function Sheet({ drawing, title, note, live, takesFocus, children }: {
  drawing: Parameters<typeof LinkDrawing>[0]['state']; title: string; note: string; live?: boolean; children: ReactNode;
  /** Replaces a form that had the keyboard, which would be left nowhere. */
  takesFocus?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (takesFocus) ref.current?.focus(); }, [takesFocus]);
  return (
    <div
      ref={ref} data-pd-sheet data-testid="connect-sheet"
      {...(takesFocus ? { tabIndex: -1, role: 'group', 'aria-labelledby': id } : {})}
    >
      <LinkDrawing state={drawing} />
      <div role={live ? 'status' : undefined}>
        <h1 id={id}>{title}</h1>
        <p style={{ marginTop: 2 }}>{note}</p>
      </div>
      {children}
    </div>
  );
}

function PasswordForm({ t, name, failure, savedRefused, canRemember, onConnect, onClose, children, incomplete }: ConnectSheetProps) {
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const wrong = failure?.kind === 'wrongPassword';
  const [dismissed, setDismissed] = useState(false);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  const showWrong = wrong && !dismissed;

  return (
    <form
      style={{ display: 'contents' }}
      onSubmit={e => { e.preventDefault(); if (password && !incomplete) onConnect(password, canRemember && remember); }}
    >
      <Sheet drawing="idle" title={t('viewer:sheet.title', { name })} note={t('viewer:sheet.note')}>
        {children}
        <div data-pd-sheet-field>
          <label htmlFor={id}>{t('viewer:sheet.password')}</label>
          <input
            id={id} ref={input} type="password" value={password} autoComplete="off"
            placeholder={t('viewer:sheet.passwordHint')}
            aria-invalid={showWrong || undefined} aria-describedby={showWrong ? `${id}-wrong` : undefined}
            onChange={e => { setPassword(e.target.value); setDismissed(true); }}
          />
          {showWrong && (
            <span id={`${id}-wrong`} role="alert" data-pd-sheet-wrong>
              {savedRefused ? t('viewer:sheet.savedRefused') : t('viewer:sheet.wrong')}
            </span>
          )}
        </div>
        {canRemember && (
          <label data-pd-sheet-check>
            <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />
            <span>{t('viewer:sheet.remember')}<small>{t('viewer:sheet.rememberNote')}</small></span>
          </label>
        )}
        <div data-pd-sheet-actions>
          <Button variant="secondary" onClick={onClose}>{t('viewer:sheet.cancel')}</Button>
          <Button type="submit" disabled={!password || incomplete}>{t('viewer:sheet.connect')}</Button>
        </div>
      </Sheet>
    </form>
  );
}

function FailureView({ t, name, failure, lastSeen, onAgain, onClose, onOtherAccount, children, onChange }: ConnectSheetProps & { failure: Failure; onChange: () => void }) {
  const words: Record<Failure['kind'], [title: string, note: string]> = {
    wrongPassword: ['', ''],
    declined: [t('viewer:sheet.declined'), t('viewer:sheet.declinedNote', { name })],
    notAnswering: [
      t('viewer:sheet.notAnswering', { name }),
      lastSeen ? t('viewer:sheet.notAnsweringSeen', { when: lastSeen }) : t('viewer:sheet.notAnsweringNote'),
    ],
    noAccess: [t('viewer:sheet.noAccess'), t(onOtherAccount ? 'viewer:sheet.noAccessNote' : 'viewer:sheet.noAccessAsk')],
    other: [t('viewer:sheet.failed', { name }), t(failure.key, { code: failure.code ?? '' })],
  };
  const [title, note] = words[failure.kind];
  const first = useRef<HTMLDivElement>(null);
  // The button that moves things on, so Enter does.
  useEffect(() => { first.current?.querySelector<HTMLButtonElement>('button:last-of-type')?.focus(); }, []);
  return (
    <Sheet drawing="broken" live title={title} note={note}>
      <div data-pd-sheet-actions ref={first}>
        <Button variant="secondary" onClick={onClose}>{t('viewer:sheet.close')}</Button>
        {children && failure.kind === 'notAnswering' && (
          <Button variant="secondary" onClick={onChange}>{t('viewer:sheet.changeMachine')}</Button>
        )}
        {failure.kind === 'noAccess'
          ? onOtherAccount && <Button onClick={onOtherAccount}>{t('viewer:sheet.otherAccount')}</Button>
          : <Button onClick={onAgain}>{t(failure.kind === 'declined' ? 'viewer:sheet.askAgain' : 'viewer:sheet.tryAgain')}</Button>}
      </div>
    </Sheet>
  );
}
