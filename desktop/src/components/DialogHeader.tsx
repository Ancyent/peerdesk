import { Button } from '@pd/ui';

interface Props {
  /** Put on the title so the Modal's labelledBy can point at it. */
  titleId: string;
  title: string;
  /** Accessible name of the close button. */
  closeLabel: string;
  /** Omit to hide the close button (e.g. while an update installs). */
  onClose?: () => void;
}

/** Title row for a desktop dialog rendered through the shared Modal: the
 *  title the dialog is labelled by, and a labelled close button. */
export function DialogHeader({ titleId, title, closeLabel, onClose }: Props) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '-6px -6px 10px 0' }}>
      <h2 id={titleId} style={{ flex: 1, margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--text-1)' }}>
        {title}
      </h2>
      {onClose && (
        <Button variant="icon" aria-label={closeLabel} title={closeLabel} onClick={onClose} style={{ fontSize: 18 }}>
          <span aria-hidden>×</span>
        </Button>
      )}
    </div>
  );
}
