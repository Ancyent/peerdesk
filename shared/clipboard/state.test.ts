import { describe, it, expect } from 'vitest';
import { ViewerClipboardState } from './state';
import { MAX_TEXT_BYTES } from './protocol';

describe('viewer clipboard state', () => {
  it('sends the local clipboard the first time it is read', () => {
    // Copy something, connect, paste on the host: that must work.
    const s = new ViewerClipboardState();
    expect(s.observeLocal('copied before connecting')).toEqual({ action: 'send', text: 'copied before connecting' });
  });

  it('sends a change once', () => {
    const s = new ViewerClipboardState();
    s.observeLocal('a');
    expect(s.observeLocal('a')).toEqual({ action: 'none' });
    expect(s.observeLocal('b')).toEqual({ action: 'send', text: 'b' });
    expect(s.observeLocal('b')).toEqual({ action: 'none' });
  });

  it('does not echo host text back to the host', () => {
    const s = new ViewerClipboardState();
    s.observeLocal('mine');
    s.remoteWritten('from the host');
    expect(s.observeLocal('from the host')).toEqual({ action: 'none' });
  });

  it('never sends an empty clipboard', () => {
    expect(new ViewerClipboardState().observeLocal('')).toEqual({ action: 'none' });
  });

  it('does not send the stale local text while host text is pending', () => {
    // The write of the host's text failed (no focus): the local clipboard still
    // holds the old text. Sending it would overwrite, on the host, what the
    // user just copied there.
    const s = new ViewerClipboardState();
    s.observeLocal('old local');
    s.remoteWriteFailed('new on host');
    expect(s.pendingRemote).toBe('new on host');
    expect(s.observeLocal('old local')).toEqual({ action: 'none' });
    expect(s.observeLocal('old local')).toEqual({ action: 'none' });
  });

  it('does not send the stale text even when it was never synced before', () => {
    const s = new ViewerClipboardState();
    s.remoteWriteFailed('new on host');
    expect(s.observeLocal('something old')).toEqual({ action: 'none' });
  });

  it('lets a fresh local copy supersede pending host text', () => {
    const s = new ViewerClipboardState();
    s.remoteWriteFailed('new on host');
    s.observeLocal('old local');
    expect(s.observeLocal('copied locally afterwards')).toEqual({ action: 'send', text: 'copied locally afterwards' });
    expect(s.pendingRemote).toBeNull();
  });

  it('clears the pending text once it is written', () => {
    const s = new ViewerClipboardState();
    s.remoteWriteFailed('host');
    s.remoteWritten('host');
    expect(s.pendingRemote).toBeNull();
    expect(s.observeLocal('host')).toEqual({ action: 'none' });
  });

  it('reports an oversized clipboard once instead of sending it', () => {
    const s = new ViewerClipboardState();
    const big = 'x'.repeat(MAX_TEXT_BYTES + 1);
    expect(s.observeLocal(big)).toEqual({ action: 'too_large', size: MAX_TEXT_BYTES + 1 });
    expect(s.observeLocal(big)).toEqual({ action: 'none' });
  });

  it('sends an explicit text even if unchanged, but not empty or oversized', () => {
    const s = new ViewerClipboardState();
    s.observeLocal('same');
    expect(s.explicit('same')).toEqual({ action: 'send', text: 'same' });
    expect(s.explicit('')).toEqual({ action: 'none' });
    expect(s.explicit('x'.repeat(MAX_TEXT_BYTES + 1)).action).toBe('too_large');
  });
});
