import { useCallback, useRef, useState } from 'react';

const CHUNK_SIZE = 64 * 1024; // 64 KB

export interface TransferState {
  id: string;
  name: string;
  size: number;
  sent: number;
  status: 'sending' | 'done' | 'error';
  /** The host's own words when it refused or failed the transfer. */
  reason?: string;
}

export function useFileTransfer(ftChannel: RTCDataChannel | null) {
  const [transfer, setTransfer] = useState<TransferState | null>(null);
  const pendingResolve = useRef<Map<string, (accepted: boolean) => void>>(new Map());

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
    if (!ftChannel || ftChannel.readyState !== 'open') return;

    const id = crypto.randomUUID();
    setTransfer({ id, name: file.name, size: file.size, sent: 0, status: 'sending' });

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

    if (!accepted) {
      setTransfer(s => s ? { ...s, status: 'error' } : null);
      return;
    }

    const buffer = await file.arrayBuffer();
    let offset = 0;
    while (offset < buffer.byteLength) {
      if (ftChannel.readyState !== 'open') {
        setTransfer(s => s ? { ...s, status: 'error' } : null);
        return;
      }
      if (ftChannel.bufferedAmount > 1024 * 1024) {
        // Back-pressure: wait for buffer to drain
        await new Promise(r => setTimeout(r, 50));
        continue;
      }
      const chunk = buffer.slice(offset, offset + CHUNK_SIZE);
      try {
        ftChannel.send(chunk);
      } catch {
        setTransfer(s => s ? { ...s, status: 'error' } : null);
        return;
      }
      offset += chunk.byteLength;
      setTransfer(s => s ? { ...s, sent: offset } : null);
      await new Promise(r => setTimeout(r, 0));
    }
  }, [ftChannel]);

  return { transfer, sendFile, handleMessage };
}
