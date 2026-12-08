import { describe, it, expect } from 'vitest';
import { viewerActions } from './toolbarActions';

const ids = (caps: Parameters<typeof viewerActions>[0]) => viewerActions(caps).map((a) => a.id);

describe('viewerActions', () => {
  it('lists every action in one order when the host allows everything', () => {
    expect(ids({ canFileTransfer: true, canClipboard: true, canAudio: true }))
      .toEqual(['stats', 'cursor', 'quality', 'files', 'clipboard', 'audio']);
  });

  it('keeps files for a host that said nothing, but not clipboard or audio', () => {
    expect(ids({})).toEqual(['stats', 'cursor', 'quality', 'files']);
  });

  it('drops each action the host denied', () => {
    expect(ids({ canFileTransfer: false, canClipboard: false, canAudio: false }))
      .toEqual(['stats', 'cursor', 'quality']);
  });
});
