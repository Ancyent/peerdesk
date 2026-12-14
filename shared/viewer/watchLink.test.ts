import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LINK_GRACE_MS, PULSE_MS, SILENT_PULSES, watchLink } from './watchLink';

class FakePc extends EventTarget {
  connectionState: string | undefined = 'new';
  iceConnectionState = 'new';
  /** What the other end sent so far; null where the webview does not say. */
  bytes: number | null = null;
  async getStats() {
    return new Map([['p', { type: 'candidate-pair', ...(this.bytes === null ? {} : { bytesReceived: this.bytes }) }]]);
  }
  ice(state: string) { this.iceConnectionState = state; this.dispatchEvent(new Event('iceconnectionstatechange')); }
  go(state: string) { this.connectionState = state; this.dispatchEvent(new Event('connectionstatechange')); }
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function setup() {
  const pc = new FakePc();
  const events: string[] = [];
  const stop = watchLink(pc as unknown as RTCPeerConnection, e => events.push(e));
  return { pc, events, stop };
}

describe('watchLink', () => {
  it('reports the link coming up once', () => {
    const { pc, events } = setup();
    pc.go('connecting'); pc.go('connected'); pc.go('connected');
    expect(events).toEqual(['up']);
  });

  it('forgives a short silence', () => {
    const { pc, events } = setup();
    pc.go('connected'); pc.go('disconnected');
    vi.advanceTimersByTime(LINK_GRACE_MS - 1);
    pc.go('connected');
    vi.advanceTimersByTime(LINK_GRACE_MS * 2);
    expect(events).toEqual(['up']);
  });

  it('reports a long silence once, and a failure after it adds nothing', () => {
    const { pc, events } = setup();
    pc.go('connected'); pc.go('disconnected');
    vi.advanceTimersByTime(LINK_GRACE_MS);
    pc.go('failed');
    expect(events).toEqual(['up', 'lost']);
  });

  it('does not count a route without agreed keys as up', () => {
    const { pc, events } = setup();
    pc.go('connecting'); pc.ice('connected');
    expect(events).toEqual([]);
    pc.go('failed');
    expect(events).toEqual(['lost']);
  });

  it('believes the route where the webview says nothing better', () => {
    const { pc, events } = setup();
    pc.connectionState = undefined;
    pc.ice('connected');
    expect(events).toEqual(['up']);
  });

  it('counts an open channel as up, whatever the states say', () => {
    const pc = new FakePc();
    const channel = Object.assign(new EventTarget(), { readyState: 'connecting' });
    const events: string[] = [];
    watchLink(pc as unknown as RTCPeerConnection, e => events.push(e), channel as unknown as RTCDataChannel);
    pc.go('connecting'); pc.ice('connected');
    channel.readyState = 'open';
    channel.dispatchEvent(new Event('open'));
    expect(events).toEqual(['up']);
  });

  it('reports a failure at once', () => {
    const { pc, events } = setup();
    pc.go('failed');
    expect(events).toEqual(['lost']);
  });

  it('says nothing once it is told to stop', () => {
    const { pc, events, stop } = setup();
    pc.go('connected'); pc.go('disconnected');
    stop();
    vi.advanceTimersByTime(LINK_GRACE_MS * 2);
    pc.go('failed');
    expect(events).toEqual(['up']);
  });

  const pulses = async (n: number, each?: () => void) => {
    for (let i = 0; i < n; i++) { each?.(); await vi.advanceTimersByTimeAsync(PULSE_MS); }
  };

  it('notices the silence before the browser does, once', async () => {
    const { pc, events } = setup();
    pc.go('connected');
    await pulses(20, () => { pc.bytes = (pc.bytes ?? 0) + 80; });
    expect(events).toEqual(['up']);
    await pulses(SILENT_PULSES);
    expect(events).toEqual(['up', 'lost']);
    await pulses(SILENT_PULSES * 3);
    pc.go('failed');
    expect(events).toEqual(['up', 'lost']);
  });

  it('a still screen is not silence: the checks between the two ends count', async () => {
    const { pc, events } = setup();
    pc.go('connected');
    let n = 0;
    await pulses(60, () => { if (n++ % 3 === 0) pc.bytes = (pc.bytes ?? 0) + 1; });
    expect(events).toEqual(['up']);
  });

  it('leaves it to the browser where the webview gives no numbers, or only zeros', async () => {
    const { pc, events } = setup();
    pc.go('connected');
    await pulses(SILENT_PULSES * 3);
    pc.bytes = 0;
    await pulses(SILENT_PULSES * 3);
    expect(events).toEqual(['up']);
  });
});
