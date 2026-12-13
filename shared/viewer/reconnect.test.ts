import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GIVE_UP_MS, REJOIN_MS, REOFFER_MS, REOFFER_ONLINE_MS, Reconnector, RETRY_DELAYS_MS } from './reconnect';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function setup(linkToServer = true) {
  const reoffer = vi.fn(() => linkToServer);
  const rejoin = vi.fn();
  const phases: string[] = [];
  const r = new Reconnector({ reoffer, rejoin }, p => phases.push(p));
  return { r, reoffer, rejoin, phases };
}

describe('Reconnector', () => {
  it('first sends a new offer on the link it has, asking nobody again', () => {
    const { r, reoffer, rejoin, phases } = setup();
    r.lost();
    expect(reoffer).toHaveBeenCalledTimes(1);
    expect(rejoin).not.toHaveBeenCalled();
    r.stop();
    expect(phases).toEqual(['trying', 'idle']);
    vi.advanceTimersByTime(GIVE_UP_MS * 2);
    expect(rejoin).not.toHaveBeenCalled();
  });

  it('asks from the beginning when the new offer is not answered', () => {
    const { r, rejoin } = setup();
    r.lost();
    vi.advanceTimersByTime(REOFFER_MS);
    vi.advanceTimersByTime(RETRY_DELAYS_MS[0] + 1);
    expect(rejoin).toHaveBeenCalledTimes(1);
  });

  it('asks from the beginning at once when the link to the server is gone too', () => {
    const { r, rejoin } = setup(false);
    r.lost();
    expect(rejoin).toHaveBeenCalledTimes(1);
  });

  it('sends no second request while someone on the host is deciding', () => {
    const { r, rejoin } = setup(false);
    r.lost();
    r.expect(75_000);
    vi.advanceTimersByTime(50_000);
    expect(rejoin).toHaveBeenCalledTimes(1);
    r.stop();
    vi.advanceTimersByTime(GIVE_UP_MS);
    expect(rejoin).toHaveBeenCalledTimes(1);
  });

  it('waits longer after each failure, stays under the server limit and gives up', () => {
    const { r, rejoin, phases } = setup(false);
    const at: number[] = [];
    const start = Date.now();
    rejoin.mockImplementation(() => { at.push(Date.now() - start); r.failed(); });
    r.lost();
    vi.advanceTimersByTime(GIVE_UP_MS * 3);
    const gaps = at.slice(1).map((t, i) => t - at[i]);
    expect(gaps.slice(0, 5)).toEqual([1_000, 2_000, 4_000, 8_000, 15_000]);
    // The server takes 30 new links a minute from one address.
    expect(at.filter(t => t < 60_000).length).toBeLessThan(10);
    expect(at.at(-1)).toBeLessThanOrEqual(GIVE_UP_MS);
    expect(phases).toEqual(['trying', 'gaveUp']);
  });

  it('treats silence as a failure', () => {
    const { r, rejoin } = setup(false);
    r.lost();
    vi.advanceTimersByTime(REJOIN_MS + RETRY_DELAYS_MS[1]);
    expect(rejoin).toHaveBeenCalledTimes(2);
  });

  it('starts over when the user asks, even after giving up', () => {
    const { r, rejoin, phases } = setup(false);
    r.lost();
    vi.advanceTimersByTime(GIVE_UP_MS * 3);
    const before = rejoin.mock.calls.length;
    r.retry();
    expect(rejoin).toHaveBeenCalledTimes(before + 1);
    expect(phases.at(-1)).toBe('trying');
  });

  it('ignores a failure that arrives after it stopped', () => {
    const { r, rejoin, phases } = setup();
    r.failed();
    r.expect(10);
    vi.advanceTimersByTime(GIVE_UP_MS);
    expect(rejoin).not.toHaveBeenCalled();
    expect(phases).toEqual([]);
  });

  it('back on a network it tries at once, instead of waiting for its turn', () => {
    const { r, reoffer, rejoin } = setup(false);
    rejoin.mockImplementation(() => r.failed());
    r.lost();
    vi.advanceTimersByTime(20_000);
    const before = rejoin.mock.calls.length;
    r.online();
    expect(rejoin).toHaveBeenCalledTimes(before + 1);
    expect(reoffer).toHaveBeenCalledTimes(2);
  });

  it('back on a network, an old link that does not answer is dropped sooner', () => {
    const { r, reoffer, rejoin } = setup();
    r.lost();
    vi.advanceTimersByTime(3_000);
    r.online();
    expect(reoffer).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(REOFFER_ONLINE_MS + RETRY_DELAYS_MS[0] + 1);
    expect(rejoin).toHaveBeenCalledTimes(1);
  });

  it('a network coming back means nothing to a session that is up, or over', () => {
    const { r, reoffer, rejoin } = setup();
    r.online();
    expect(reoffer).not.toHaveBeenCalled();
    r.lost();
    vi.advanceTimersByTime(GIVE_UP_MS * 2);
    const n = rejoin.mock.calls.length;
    r.online();
    expect(rejoin).toHaveBeenCalledTimes(n);
  });
});
