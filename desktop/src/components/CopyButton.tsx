import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, useNotify } from '@pd/ui';
import type { ButtonVariant } from '@pd/ui';

interface Props {
  /** What goes on the clipboard. */
  text: string;
  /** Accessible name. Required because an icon-only copy button has no text. */
  label: string;
  /** Visible content; defaults to the label. */
  children?: ReactNode;
  variant?: ButtonVariant;
  title?: string;
  style?: CSSProperties;
  /** For the span around the button, e.g. to make it fill its row. */
  wrapStyle?: CSSProperties;
  /** 'tick' swaps the label for a check mark for a moment; 'toast' says
   *  "Copied" in a toast, for a button that goes away once it has copied. */
  feedback?: 'tick' | 'toast';
  /** Runs after a successful copy. */
  onCopied?: () => void;
}

const TICK_MS = 1500;

const VISUALLY_HIDDEN: CSSProperties = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
  overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0,
};

/** A Button that copies text and says so: a brief check mark (announced to
 *  screen readers too) or a toast, and an error toast when the clipboard
 *  refuses. */
export function CopyButton({
  text, label, children, variant = 'secondary', title, style, wrapStyle, feedback = 'tick', onCopied,
}: Props) {
  const { t } = useTranslation(['common', 'notify']);
  const { notify } = useNotify();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const copy = () => {
    // Wrapped so a missing clipboard API (a sync throw) takes the error path too.
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(() => {
        if (feedback === 'toast') {
          notify.success(t('common:copied'));
        } else {
          setCopied(true);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), TICK_MS);
        }
        onCopied?.();
      })
      .catch(() => notify.error(t('notify:clipboardFailed')));
  };

  return (
    <span style={{ position: 'relative', display: 'inline-flex', flexShrink: 0, ...wrapStyle }}>
      <Button variant={variant} aria-label={label} title={title} success={copied} style={style} onClick={copy}>
        {children ?? label}
      </Button>
      <span role="status" style={VISUALLY_HIDDEN}>{copied ? t('common:copied') : ''}</span>
    </span>
  );
}
