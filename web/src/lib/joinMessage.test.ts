import { describe, it, expect } from 'vitest';
import { buildJoin } from './joinMessage';

describe('buildJoin', () => {
  it('carries the token and the connect ticket when there are both', () => {
    expect(buildJoin('123456789', 'pw', 'tok', 'v1.p.s')).toEqual({
      type: 'join', peer_id: '123456789', password: 'pw', token: 'tok', ticket: 'v1.p.s',
    });
  });

  it('leaves the ticket out entirely when none was obtained', () => {
    const msg = buildJoin('123456789', 'pw', 'tok', undefined);
    expect('ticket' in msg).toBe(false);
    expect(msg.token).toBe('tok');
  });

  it('leaves the token out when signed out', () => {
    const msg = buildJoin('123456789', 'pw', null, undefined);
    expect(msg).toEqual({ type: 'join', peer_id: '123456789', password: 'pw' });
  });
});
