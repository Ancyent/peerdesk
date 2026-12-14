// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { REQUEST_TIMEOUT_MS } from './api';
import { MACHINES_POLL_MS, PLACES_EVERY_MS, useMachines } from './useMachines';
import { REACHABLE_RETRY_MS, useServerReachable } from '../hooks/useServerReachable';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const MACHINE = { id: 'm1', peer_id: '987654321', name: 'Reception PC', location_id: 'l1', company_id: 'c1', approval_status: 'approved' };

let root: Root;
let routes: Record<string, () => Response | Promise<Response>>;
let calls: string[];

beforeEach(() => {
  vi.useFakeTimers();
  root = createRoot(document.createElement('div'));
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace('https://s.example/api', '');
    calls.push(path);
    const route = routes[path];
    if (!route) throw new Error(`no route ${path}`);
    return Promise.race([route(), new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })]);
  }));
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); });

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('useMachines', () => {
  let out: ReturnType<typeof useMachines>;
  function Probe({ userId, token = 'tok' }: { userId: string | null; token?: string | null }) {
    out = useMachines({ serverUrl: 'https://s.example/', userId, getToken: async () => token });
    return null;
  }
  beforeEach(() => {
    routes = {
      '/machines': () => json([MACHINE]),
      '/companies': () => json([{ id: 'c1', name: 'Acme' }, { id: 'c2', name: 'Beta' }]),
      '/companies/c1/locations': () => json([{ id: 'l1', name: 'Warehouse', company_id: 'c1' }, { id: 'l3', name: 'Shop', company_id: 'c1' }]),
      '/companies/c2/locations': () => json([{ id: 'l2', name: 'Warehouse', company_id: 'c2' }]),
      '/locations/l1/groups': () => json([{ id: 'g1', name: 'Tills' }]),
      '/locations/l2/groups': () => json([]),
      '/locations/l3/groups': () => json([]),
    };
  });

  const tokenFor = (account: string) => `h.${btoa(JSON.stringify({ account_id: account }))}.s`;

  it('asks for the relay servers as the signed-in person', async () => {
    routes['/turn/credentials'] = () => json({ urls: ['turn:r:1', 'stun:r:1'], username: 'u', credential: 'c', ttl: 60 });
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    expect(await out.iceServers()).toEqual([{ urls: ['stun:r:1'] }, { urls: ['turn:r:1'], username: 'u', credential: 'c' }]);
  });

  it('knows an admin by the account in use, not by any other', async () => {
    routes['/auth/accounts'] = () => json([{ account_id: 'a1', role: 'admin' }, { account_id: 'a2', role: 'member' }]);
    act(() => root.render(<Probe userId="u1" token={tokenFor('a1')} />));
    await tick();
    expect(out.isAdmin).toBe(true);
    act(() => root.render(<Probe userId="u2" token={tokenFor('a2')} />));
    await tick();
    expect(out.isAdmin).toBe(false);
  });

  it('shows a saved, forgotten or changed setting at once', async () => {
    routes['/machines/m1/saved-password'] = () => new Response(null, { status: 204 });
    routes['/machines/m1/update-policy'] = () => json({});
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    await act(async () => { await out.savePassword('m1', 'pw'); });
    expect(out.machines[0].has_saved_password).toBe(true);
    await act(async () => { await out.setAutoUpdate('m1', false); });
    expect(out.machines[0].auto_update).toBe(false);
    await act(async () => { await out.forgetPassword('m1'); });
    expect(out.machines[0].has_saved_password).toBe(false);
  });

  it('shows a new name and group at once, and looks the place up', async () => {
    routes['/machines/m1'] = () => json({ ...MACHINE, name: 'Till' });
    routes['/machines/m1/placement'] = () => json({ ...MACHINE, location_id: 'l2', company_id: 'c2', group_id: 'g1', group_name: 'IT' });
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    await act(async () => { await out.rename('m1', 'Till'); });
    expect(out.machines[0].name).toBe('Till');
    const before = calls.filter(c => c === '/machines').length;
    await act(async () => { await out.place('m1', { company_id: 'c2', location_id: 'l2', group_id: 'g1' }); });
    expect(calls.filter(c => c === '/machines').length).toBe(before + 1);
  });

  it('knows the newest release, and does without where there is none', async () => {
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    expect(out.latest).toBeNull();
    routes['/releases/latest'] = () => json({ tag_name: 'v0.6.19' });
    act(() => root.render(<Probe userId="u2" />));
    await tick();
    expect(out.latest).toBe('0.6.19');
  });

  it('reads no saved password as none, and a failure as a failure', async () => {
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    routes['/machines/m1/saved-password'] = () => json({}, 404);
    await act(async () => { expect(await out.savedPassword('m1')).toBeNull(); });
    routes['/machines/m1/saved-password'] = () => json({}, 500);
    await act(async () => { await expect(out.savedPassword('m1')).rejects.toThrow(); });
  });

  it('asks nothing while signed out', async () => {
    act(() => root.render(<Probe userId={null} />));
    await tick(MACHINES_POLL_MS * 2);
    expect(out.status).toBe('signedOut');
    expect(calls).toEqual([]);
  });

  it('loads machines and the whole organization, in the order of a tree', async () => {
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    expect(out.status).toBe('ready');
    expect(out.machines).toHaveLength(1);
    expect(out.places.map(p => p.path.join(' / '))).toEqual(['Acme', 'Acme / Warehouse', 'Acme / Warehouse / Tills', 'Acme / Shop', 'Beta', 'Beta / Warehouse']);
  });

  it('does not ask for the places again on every refresh', async () => {
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    await tick(MACHINES_POLL_MS);
    expect(calls.filter(c => c === '/machines')).toHaveLength(2);
    expect(calls.filter(c => c === '/companies')).toHaveLength(1);
  });

  it('finds a place somebody made later, with no machine in it', async () => {
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    routes['/companies'] = () => json([{ id: 'c1', name: 'Acme' }, { id: 'c2', name: 'Beta' }, { id: 'c3', name: 'New' }]);
    routes['/companies/c3/locations'] = () => json([]);
    await tick(PLACES_EVERY_MS + MACHINES_POLL_MS);
    expect(out.places[out.places.length - 1].name).toBe('New');
  });

  it('keeps the list when a refresh fails, and recovers', async () => {
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    routes['/machines'] = () => { throw new TypeError('offline'); };
    await tick(MACHINES_POLL_MS);
    expect(out.status).toBe('error');
    expect(out.machines).toHaveLength(1);
    routes['/machines'] = () => json([MACHINE]);
    await tick(MACHINES_POLL_MS);
    expect(out.status).toBe('ready');
  });

  it('gives up on a request that never ends, and loads again', async () => {
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    routes['/machines'] = () => new Promise<Response>(() => {});
    await tick(MACHINES_POLL_MS);
    expect(out.status).toBe('ready');
    await tick(REQUEST_TIMEOUT_MS);
    expect(out.status).toBe('error');
    routes['/machines'] = () => json([MACHINE]);
    await tick(MACHINES_POLL_MS);
    expect(out.status).toBe('ready');
  });

  it('shows the machines even if the place names cannot be read', async () => {
    routes['/companies'] = () => json({}, 500);
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    expect(out.status).toBe('ready');
    expect(out.places).toEqual([]);
  });

  it('drops the list on sign-out, even with an answer still on its way', async () => {
    let answer!: (r: Response) => void;
    routes['/machines'] = () => new Promise<Response>(r => { answer = r; });
    act(() => root.render(<Probe userId="u1" />));
    await tick();
    act(() => root.render(<Probe userId={null} />));
    await act(async () => { answer(json([MACHINE])); });
    await tick();
    expect(out.status).toBe('signedOut');
    expect(out.machines).toEqual([]);
  });
});

describe('useServerReachable', () => {
  let out: ReturnType<typeof useServerReachable>;
  function Probe({ url }: { url: string | null }) { out = useServerReachable(url); return null; }

  it('says nothing without a server', async () => {
    routes = {};
    act(() => root.render(<Probe url={null} />));
    await tick(60_000);
    expect(out.reachable).toBeNull();
    expect(calls).toEqual([]);
  });

  it('needs two failures before it says the server is down', async () => {
    routes = { '/health': () => json({}, 502) };
    act(() => root.render(<Probe url="https://s.example" />));
    await tick();
    expect(out.reachable).toBeNull();
    await tick(REACHABLE_RETRY_MS);
    expect(out.reachable).toBe(false);
  });

  it('comes back on a manual check', async () => {
    routes = { '/health': () => { throw new TypeError('offline'); } };
    act(() => root.render(<Probe url="https://s.example" />));
    await tick(REACHABLE_RETRY_MS);
    expect(out.reachable).toBe(false);
    routes['/health'] = () => json({ status: 'ok' });
    act(() => out.check());
    await tick();
    expect(out.reachable).toBe(true);
  });
});
