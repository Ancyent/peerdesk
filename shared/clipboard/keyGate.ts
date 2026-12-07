// Holding a paste keystroke until the local clipboard has reached the host.
//
// The clipboard text and the keystroke travel on different data channels, so
// without this the host could receive Ctrl+V before the text it should paste.
// While a paste is held every later key event queues behind it, so the remote
// still sees the user's keys in the order they were pressed.

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** Ctrl+V, Cmd+V, or Shift+Insert. */
export function isPasteShortcut(e: KeyLike): boolean {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyV' || e.key === 'v' || e.key === 'V')) return true;
  return e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'Insert';
}

export class KeyGate {
  private queue: Array<() => void> | null = null;

  /** Send now, or after the paste being held. */
  run(send: () => void): void {
    if (this.queue) this.queue.push(send);
    else send();
  }

  /** Send `send` (the paste keystroke) once `before` settles, whichever way. */
  hold(before: Promise<unknown>, send: () => void): void {
    if (this.queue) {
      this.queue.push(send);
      return;
    }
    this.queue = [send];
    const release = () => {
      const q = this.queue ?? [];
      this.queue = null;
      for (const f of q) f();
    };
    before.then(release, release);
  }

  get holding(): boolean {
    return this.queue !== null;
  }
}
