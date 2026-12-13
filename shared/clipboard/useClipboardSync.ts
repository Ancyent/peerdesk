// Two-way clipboard sync for a viewer session, shared by the web and desktop
// viewers. Each viewer supplies its own LocalClipboard: the browser's
// Clipboard API on the web, the system clipboard through Tauri on desktop.
import { useCallback, useEffect, useRef, useState } from 'react';
import { encodeText, encodeTooLarge, Reassembler } from './protocol';
import { ViewerClipboardState, type LocalDecision } from './state';

/**
 * Whether the local clipboard can be read without asking the user.
 * - granted: yes (desktop, or a browser that has been given the permission)
 * - prompt: reading would show a permission prompt, so only on request
 * - denied: the user or the browser refused
 * - unsupported: no way to read it outside a paste (Firefox, Safari, an
 *   insecure origin) -- the panel's paste box is the way in
 */
export type ReadAccess = 'granted' | 'prompt' | 'denied' | 'unsupported';

export interface LocalClipboard {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
  readAccess(): Promise<ReadAccess>;
}

export type ClipboardNotice =
  | { kind: 'remote_too_large'; size: number }
  | { kind: 'local_too_large'; size: number }
  | null;

export type SendResult = 'sent' | 'too_large' | 'empty' | 'unavailable' | 'failed';

export interface ClipboardSyncOptions {
  /** The host announced clipboard sync for this session. */
  enabled: boolean;
  /** Not in front of the user: what is copied here stays here for now. */
  paused?: boolean;
  /** Sends messages on the session's clipboard channel; false if it is not open. */
  send: (messages: string[]) => boolean;
  local: LocalClipboard;
  /** Poll the local clipboard this often while the window has focus and
   *  reading needs no prompt. Omit to sync only on focus and paste. */
  pollMs?: number;
}

export interface ClipboardSync {
  /** Feed every message from the clipboard data channel here. */
  receive(raw: unknown): void;
  /** The last text copied on the host during this session. */
  remoteText: string | null;
  /** That text is not on the local clipboard yet (the write was refused). */
  pendingWrite: boolean;
  access: ReadAccess;
  notice: ClipboardNotice;
  /** Read the local clipboard and send it if it changed. Never prompts. */
  syncLocal(): Promise<boolean>;
  /** Before forwarding a paste keystroke (a user gesture): sync the local
   *  clipboard, asking for access if the browser would, bounded in time. */
  beforePaste(): Promise<void>;
  /** From a user gesture: retry writing pending host text locally. */
  flushPending(): void;
  /** From a user gesture: ask for read access (may prompt), then sync. */
  requestAccess(): Promise<void>;
  /** From a user gesture: put the last host text on the local clipboard. */
  copyRemote(): Promise<boolean>;
  /** Send this text to the host, changed or not. */
  sendText(text: string): SendResult;
  /** From a user gesture: read the local clipboard and send it. */
  sendLocalClipboard(): Promise<SendResult>;
}

/** How long a paste keystroke may wait for the clipboard to be read. */
export const PASTE_WAIT_MS = 400;
/** After sending, how long before the keystroke follows, so the host has
 *  written the text before Ctrl+V reaches it. */
export const PASTE_SETTLE_MS = 40;

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export function useClipboardSync({ enabled, paused = false, send, local, pollMs }: ClipboardSyncOptions): ClipboardSync {
  const [remoteText, setRemoteText] = useState<string | null>(null);
  const [pendingWrite, setPendingWrite] = useState(false);
  const [access, setAccess] = useState<ReadAccess>('unsupported');
  const [notice, setNotice] = useState<ClipboardNotice>(null);

  const stateRef = useRef(new ViewerClipboardState());
  const reassemblerRef = useRef(new Reassembler());
  const idRef = useRef(0);
  const readingRef = useRef<Promise<boolean> | null>(null);
  const live = { enabled, send, local, access };
  const liveRef = useRef(live);
  liveRef.current = live;

  // A new session (or a host that turned sync off) starts from nothing.
  useEffect(() => {
    if (enabled) return;
    stateRef.current = new ViewerClipboardState();
    reassemblerRef.current = new Reassembler();
    setRemoteText(null);
    setPendingWrite(false);
    setNotice(null);
  }, [enabled]);

  const transmit = useCallback((d: LocalDecision): SendResult => {
    const { send: sendNow } = liveRef.current;
    if (d.action === 'too_large') {
      setNotice({ kind: 'local_too_large', size: d.size });
      sendNow([encodeTooLarge(d.size)]);
      return 'too_large';
    }
    if (d.action !== 'send') return 'empty';
    idRef.current = (idRef.current + 1) >>> 0;
    if (!sendNow(encodeText(idRef.current, d.text))) return 'unavailable';
    setNotice(n => (n?.kind === 'local_too_large' ? null : n));
    return 'sent';
  }, []);

  const writeRemote = useCallback((text: string) => {
    liveRef.current.local.writeText(text).then(
      () => {
        stateRef.current.remoteWritten(text);
        setPendingWrite(false);
      },
      () => {
        stateRef.current.remoteWriteFailed(text);
        setPendingWrite(true);
      },
    );
  }, []);

  const receive = useCallback((raw: unknown) => {
    if (!liveRef.current.enabled) return;
    const r = reassemblerRef.current.push(raw);
    if (r.kind === 'text') {
      setRemoteText(r.text);
      setNotice(n => (n?.kind === 'remote_too_large' ? null : n));
      writeRemote(r.text);
    } else if (r.kind === 'too_large') {
      setNotice({ kind: 'remote_too_large', size: r.size });
    }
  }, [writeRemote]);

  const syncLocal = useCallback((): Promise<boolean> => {
    const { enabled: on, access: acc, local: lc } = liveRef.current;
    if (!on || acc !== 'granted') return Promise.resolve(false);
    if (readingRef.current) return readingRef.current;
    const p = lc.readText().then(
      text => transmit(stateRef.current.observeLocal(text)) === 'sent',
      () => false,
    ).finally(() => { readingRef.current = null; });
    readingRef.current = p;
    return p;
  }, [transmit]);

  const refreshAccess = useCallback(async () => {
    let a: ReadAccess;
    try { a = await liveRef.current.local.readAccess(); } catch { a = 'unsupported'; }
    setAccess(a);
    return a;
  }, []);

  /** A read made in a user gesture, which may show the browser's prompt. */
  const readInGesture = useCallback(async (): Promise<boolean> => {
    let sent = false;
    try {
      const text = await liveRef.current.local.readText();
      sent = transmit(stateRef.current.observeLocal(text)) === 'sent';
    } catch { /* refused: refreshAccess reports it */ }
    await refreshAccess();
    return sent;
  }, [transmit, refreshAccess]);

  const beforePaste = useCallback(async () => {
    const { enabled: on, access: acc } = liveRef.current;
    if (!on) return;
    // 'prompt': a paste is the moment the user wants their clipboard over
    // there, and the keystroke is a user gesture, so this is where the
    // browser asks -- once; the answer is remembered. This paste goes ahead
    // after the wait; the next one finds access granted.
    let reading: Promise<boolean>;
    if (acc === 'granted') reading = syncLocal();
    else if (acc === 'prompt') reading = readInGesture();
    else return;
    const sent = await Promise.race([reading, sleep(PASTE_WAIT_MS).then(() => false)]);
    if (sent) await sleep(PASTE_SETTLE_MS);
  }, [syncLocal, readInGesture]);

  const flushPending = useCallback(() => {
    const pending = stateRef.current.pendingRemote;
    if (pending !== null) writeRemote(pending);
  }, [writeRemote]);

  const requestAccess = useCallback(async () => {
    // In a gesture: this read is what makes the browser ask.
    await readInGesture();
  }, [readInGesture]);

  const copyRemote = useCallback(async () => {
    const text = remoteText;
    if (text === null) return false;
    try {
      await liveRef.current.local.writeText(text);
      stateRef.current.remoteWritten(text);
      setPendingWrite(false);
      return true;
    } catch {
      return false;
    }
  }, [remoteText]);

  const sendText = useCallback((text: string): SendResult => {
    if (!liveRef.current.enabled) return 'unavailable';
    return transmit(stateRef.current.explicit(text));
  }, [transmit]);

  const sendLocalClipboard = useCallback(async (): Promise<SendResult> => {
    if (!liveRef.current.enabled) return 'unavailable';
    let text: string;
    try { text = await liveRef.current.local.readText(); } catch { void refreshAccess(); return 'failed'; }
    return transmit(stateRef.current.explicit(text));
  }, [transmit, refreshAccess]);

  // What reading needs here, now and whenever the window comes back.
  useEffect(() => {
    if (!enabled) return;
    void refreshAccess();
  }, [enabled, refreshAccess]);

  // Copy something elsewhere, come back to the session: it is sent.
  useEffect(() => {
    if (!enabled || paused) return;
    const onFocus = () => { void refreshAccess().then(() => syncLocal()); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [enabled, paused, refreshAccess, syncLocal]);

  // And while the session has focus, keep watching.
  useEffect(() => {
    if (!enabled || paused || access !== 'granted') return;
    if (typeof document !== 'undefined' && document.hasFocus()) void syncLocal();
    if (!pollMs) return;
    const id = setInterval(() => {
      if (document.hasFocus()) void syncLocal();
    }, pollMs);
    return () => clearInterval(id);
  }, [enabled, paused, access, pollMs, syncLocal]);

  return {
    receive, remoteText, pendingWrite, access, notice,
    syncLocal, beforePaste, flushPending, requestAccess, copyRemote, sendText, sendLocalClipboard,
  };
}
