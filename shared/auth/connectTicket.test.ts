import { describe, it, expect, vi, afterEach } from 'vitest';
import { obtainConnectTicket } from './connectTicket';

afterEach(() => { vi.useRealTimers(); });

describe('obtainConnectTicket', () => {
  it('returns the ticket the API minted for this peer', async () => {
    const fetchTicket = vi.fn().mockResolvedValue({ ticket: 'v1.p.s' });
    await expect(obtainConnectTicket('tok', '123456789', fetchTicket)).resolves.toBe('v1.p.s');
    expect(fetchTicket).toHaveBeenCalledWith('tok', '123456789');
  });

  it('does not ask without a session', async () => {
    const fetchTicket = vi.fn();
    await expect(obtainConnectTicket(null, '123456789', fetchTicket)).resolves.toBeUndefined();
    await expect(obtainConnectTicket(undefined, '123456789', fetchTicket)).resolves.toBeUndefined();
    expect(fetchTicket).not.toHaveBeenCalled();
  });

  it('goes on without a ticket when the API refuses (no access, standalone peer, not configured)', async () => {
    const fetchTicket = vi.fn().mockRejectedValue(new Error('404'));
    await expect(obtainConnectTicket('tok', '123456789', fetchTicket)).resolves.toBeUndefined();
  });

  it('goes on without a ticket when the API hangs', async () => {
    vi.useFakeTimers();
    const fetchTicket = vi.fn(() => new Promise<{ ticket: string }>(() => {}));
    const p = obtainConnectTicket('tok', '123456789', fetchTicket, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p).resolves.toBeUndefined();
  });

  it('ignores a malformed answer', async () => {
    const fetchTicket = vi.fn().mockResolvedValue({ ticket: '' });
    await expect(obtainConnectTicket('tok', '123456789', fetchTicket)).resolves.toBeUndefined();
  });
});
