import { useCallback, useEffect, useRef, useState } from 'react';

// The agent reads a message into 65535 bytes, and one byte more closes the
// channel with the file half sent. The desktop app's size.
export const CHUNK_SIZE = 16 * 1024;
/** Chunks between two looks at the progress. */
const BURST = 16;

export interface TransferState {
  id: string;
  name: string;
  size: number;
  sent: number;
  status: 'sending' | 'done' | 'error';
  /** The host's own words when it refused or failed the transfer. */
  reason?: string;
  /** Nothing was sent: there is nothing in it. */
  empty?: true;
}

export function useFileTransfer(ftChannel: RTCDataChannel | null) {
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const pendingResolve = useRef<Map<string, (accepted: boolean) => void>>(new Map());

  // A channel that closes takes the file on its way with it.
  useEffect(() => {
    if (!ftChannel) return;
    const closed = () => setTransfer(s => s?.status === 'sending' ? { ...s, status: 'error' } : s);
    ftChannel.addEventListener('close', closed);
    return () => { ftChannel.removeEventListener('close', closed); closed(); };
  }, [ftChannel]);

  const handleMessage = useCallback((data: string | ArrayBuffer) => {
    if (typeof data !== 'string') return;
    try {
      const msg = JSON.parse(data) as { type: string; id?: string; reason?: string };
      const resolve = msg.id ? pendingResolve.current.get(msg.id) : undefined;
      if (msg.type === 'ft_accept' && resolve) {
        pendingResolve.current.delete(msg.id!);
        resolve(true);
      } else if (msg.type === 'ft_reject') {
        // Not only a refused offer: the host also rejects a transfer it had
        // accepted when it cannot save the file. Without this the bar would
        // stay on "sending" for a file that never arrived.
        setTransfer(s => s && s.id === msg.id ? { ...s, status: 'error', reason: msg.reason } : s);
        if (resolve) {
          pendingResolve.current.delete(msg.id!);
          resolve(false);
        }
      } else if (msg.type === 'ft_done') {
        // Only the file it is about: another may be on its way by then.
        const id = msg.id;
        setTransfer(s => s && s.id === id ? { ...s, status: 'done' } : s);
        setTimeout(() => setTransfer(s => s && s.id === id ? null : s), 3000);
      }
    } catch { /* ignore */ }
  }, []);

  const sendFile = useCallback(async (file: File) => {
    const id = crypto.randomUUID();
    // There is no piece to send for an empty one, the agent would wait for it
    // for good, and it takes an empty message for the end of the channel.
    if (file.size === 0) {
      setTransfer({ id, name: file.name, size: 0, sent: 0, status: 'error', empty: true });
      return;
    }
    const open = ftChannel?.readyState === 'open';
    setTransfer({ id, name: file.name, size: file.size, sent: 0, status: open ? 'sending' : 'error' });
    if (!ftChannel || !open) return;

    ftChannel.send(JSON.stringify({
      type: 'ft_offer', id, name: file.name, size: file.size, mime: file.type,
    }));

    const accepted = await new Promise<boolean>((resolve) => {
      pendingResolve.current.set(id, resolve);
      setTimeout(() => {
        pendingResolve.current.delete(id);
        resolve(false);
      }, 15000);
    });

    const update = (change: Partial<TransferState>) =>
      setTransfer(s => s && s.id === id && s.status === 'sending' ? { ...s, ...change } : s);
    if (!accepted) { update({ status: 'error' }); return; }

    const buffer = await file.arrayBuffer();
    let offset = 0;
    let burst = 0;
    while (offset < buffer.byteLength) {
      if (ftChannel.readyState !== 'open') { update({ status: 'error' }); return; }
      if (ftChannel.bufferedAmount > 1024 * 1024) {
        // Back-pressure: wait for buffer to drain
        await new Promise(r => setTimeout(r, 20));
        continue;
      }
      const chunk = buffer.slice(offset, offset + CHUNK_SIZE);
      try {
        ftChannel.send(chunk);
      } catch {
        update({ status: 'error' });
        return;
      }
      offset += chunk.byteLength;
      burst += 1;
      if (burst % BURST === 0 || offset >= buffer.byteLength) {
        update({ sent: offset });
        await new Promise(r => setTimeout(r, 0));
      }
    }
  }, [ftChannel]);

  return { transfer, sendFile, handleMessage };
}
