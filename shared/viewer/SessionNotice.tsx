import { useEffect, useId, useRef } from 'react';
import { Button } from '../ui/Button';
import { LinkDrawing } from './LinkDrawing';
import { useSessionStyles } from './sessionStyles';
import type { T } from './t';

export interface SessionNoticeProps {
  t: T;
  name: string;
  kind: 'lost' | 'gaveUp' | 'taken' | 'ended';
  /** While lost: someone there has to accept again. */
  waiting?: boolean;
  /** Who took the session over, when known. */
  takenBy?: string | null;
  /** Ended by that machine, because nothing was done in the session. */
  idledOut?: boolean;
  /** Try once more, or take the session back. */
  onAgain: () => void;
  onClose: () => void;
}

/** Why the picture stopped, over the picture. Covers it, so nobody types into
 *  a screen that no longer listens. */
export function SessionNotice({ t, name, kind, waiting, takenBy, idledOut, onAgain, onClose }: SessionNoticeProps) {
  useSessionStyles();
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  // The dialog, not a button: this comes up while someone is typing, and their
  // next Enter or space must not end the session.
  useEffect(() => { dialog.current?.focus(); }, [kind]);

  const [title, note] = {
    lost: [t('viewer:notice.lost'), waiting ? t('viewer:sheet.waiting') : t('viewer:notice.lostNote')],
    gaveUp: [t('viewer:notice.gaveUp', { name }), t('viewer:sheet.notAnsweringNote')],
    taken: [
      takenBy ? t('viewer:notice.takenBy', { name: takenBy }) : t('viewer:notice.taken'),
      t('viewer:notice.takenNote', { name }),
    ],
    ended: idledOut
      ? [t('viewer:notice.idle'), t('viewer:notice.idleNote', { name })]
      : [t('viewer:notice.ended', { name }), t('viewer:notice.endedNote')],
  }[kind];

  return (
    <div data-pd-notice-cover data-testid="session-notice" data-kind={kind}>
      <div ref={dialog} tabIndex={-1} data-pd-sheet role="alertdialog" aria-labelledby={titleId} aria-describedby={`${titleId}-note`}>
        <LinkDrawing state={kind === 'lost' ? 'lost' : 'broken'} />
        <div aria-live="polite">
          <h1 id={titleId}>{title}</h1>
          <p id={`${titleId}-note`} style={{ marginTop: 2 }}>{note}</p>
        </div>
        <div data-pd-sheet-actions>
          <Button variant="secondary" onClick={onClose}>
            {t(kind === 'lost' ? 'viewer:bar.disconnect' : 'viewer:sheet.close')}
          </Button>
          {kind !== 'lost' && (
            <Button onClick={onAgain}>{t({ taken: 'viewer:notice.takeBack', ended: 'viewer:notice.connectAgain', gaveUp: 'viewer:sheet.tryAgain' }[kind])}</Button>
          )}
        </div>
      </div>
    </div>
  );
}
