// The viewer side of clipboard sync, without a clipboard: which local texts
// to send, and how to avoid echoes. Pure, so the rules are testable.
import { MAX_TEXT_BYTES, utf8Length } from './protocol';

export type LocalDecision =
  | { action: 'send'; text: string }
  | { action: 'too_large'; size: number }
  | { action: 'none' };

const NONE: LocalDecision = { action: 'none' };

export class ViewerClipboardState {
  /**
   * The text both sides are known to agree on: the last host text written to
   * the local clipboard, or the last local text sent. A local read equal to
   * it is not a change -- that is what stops host text bouncing straight back.
   */
  private lastSynced: string | null = null;
  /** Host text that arrived but could not be written locally (no focus or no
   *  user gesture yet). */
  private pending: string | null = null;
  /**
   * While host text is pending, the local clipboard still holds whatever was
   * there before. That stale value must not be sent: it would overwrite on
   * the host the very text the user just copied there. It is learnt from the
   * first read after the failed write; a later read that differs is a fresh
   * local copy, which supersedes the pending host text.
   */
  private staleLocal: string | undefined = undefined;

  get pendingRemote(): string | null {
    return this.pending;
  }

  remoteWritten(text: string): void {
    this.lastSynced = text;
    this.pending = null;
    this.staleLocal = undefined;
  }

  remoteWriteFailed(text: string): void {
    this.pending = text;
    this.staleLocal = undefined;
  }

  /** One read of the local clipboard: send it, or not. */
  observeLocal(text: string): LocalDecision {
    if (!text) return NONE;
    if (this.pending !== null) {
      if (this.staleLocal === undefined) {
        this.staleLocal = text;
        return NONE;
      }
      if (text === this.staleLocal) return NONE;
      this.pending = null;
      this.staleLocal = undefined;
    }
    if (text === this.lastSynced) return NONE;
    // Recorded even when too large, so an oversized clipboard is reported
    // once rather than on every poll.
    this.lastSynced = text;
    const size = utf8Length(text);
    if (size > MAX_TEXT_BYTES) return { action: 'too_large', size };
    return { action: 'send', text };
  }

  /** An explicit send (panel button): sent even if unchanged, never if empty
   *  or over the cap. */
  explicit(text: string): LocalDecision {
    if (!text) return NONE;
    const size = utf8Length(text);
    if (size > MAX_TEXT_BYTES) return { action: 'too_large', size };
    this.lastSynced = text;
    this.pending = null;
    this.staleLocal = undefined;
    return { action: 'send', text };
  }
}
