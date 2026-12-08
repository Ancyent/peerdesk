// @vitest-environment happy-dom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NotifyProvider } from '@pd/ui';
import '../i18n';
import { NetworkSettings } from './NetworkSettings';
import type { AgentStatus } from '../types';

// react-dom's act() requires this flag when @testing-library isn't in play.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

const agent = vi.hoisted(() => ({ status: null as unknown, start: () => {} }));
vi.mock('../context/AppContext', () => ({
  useAgentContext: () => ({ status: agent.status, start: agent.start }),
}));

const BASE: AgentStatus = {
  running: true,
  peer_id: '123456789',
  approval_status: 'approved',
  server_url: 'https://pd.example.test',
  access_mode: 'full',
  password: 'abc123',
  password_set: true,
  managed_by_service: null,
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(status: AgentStatus) {
  agent.status = status;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => { root!.render(<NotifyProvider><NetworkSettings /></NotifyProvider>); });
}

beforeEach(() => {
  invokeMock.mockImplementation((cmd: string) => Promise.resolve(cmd === 'get_agent_log' ? [] : undefined));
});

afterEach(() => {
  act(() => { root?.unmount(); });
  container?.remove();
  root = null;
  container = null;
  document.body.innerHTML = '';
  invokeMock.mockReset();
  vi.useRealTimers();
});

const pill = () => document.querySelector('[data-tone]') as HTMLElement;
const unsaved = () => document.querySelector('[data-testid="network-unsaved"]');
const field = (label: string) =>
  Array.from(document.querySelectorAll('label')).find((l) => l.textContent?.startsWith(label))!
    .querySelector('input') as HTMLInputElement;
const apply = () =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Apply and reconnect') as HTMLButtonElement;

function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('NetworkSettings connection status pill', () => {
  it.each([
    ['approved', 'ok', 'var(--green)'],
    ['standalone', 'ok', 'var(--green)'],
    ['pending', 'warn', 'var(--yellow)'],
    ['denied', 'bad', 'var(--red)'],
  ] as const)('colours %s as %s', (approval_status, tone, color) => {
    render({ ...BASE, approval_status });
    expect(pill().dataset.tone).toBe(tone);
    expect(pill().style.color).toBe(color);
  });
});

describe('NetworkSettings unsaved changes', () => {
  it('labels both fields', () => {
    render(BASE);
    expect(field('Server URL')).toBeDefined();
    expect(field('API key')).toBeDefined();
  });

  it('shows no hint while the fields hold the saved values', () => {
    render(BASE);
    expect(field('Server URL').value).toBe('https://pd.example.test');
    expect(unsaved()).toBeNull();
  });

  it('shows the hint once the URL is edited, and drops it when reverted', () => {
    render(BASE);
    type(field('Server URL'), 'https://other.example.test');
    expect(unsaved()?.textContent).toBe('Unsaved changes');
    type(field('Server URL'), 'https://pd.example.test');
    expect(unsaved()).toBeNull();
  });

  it('shows the hint while a new API key is typed', () => {
    render(BASE);
    type(field('API key'), 'pd_new');
    expect(unsaved()).not.toBeNull();
  });

  it('clears the hint once the edits are applied', async () => {
    vi.useFakeTimers();
    render(BASE);
    type(field('Server URL'), 'https://other.example.test');
    type(field('API key'), 'pd_new');
    await act(async () => { apply().click(); });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(invokeMock).toHaveBeenCalledWith('apply_config_link', {
      url: 'peerdesk://setup?server=https%3A%2F%2Fother.example.test&api_key=pd_new',
    });
    expect(unsaved()).toBeNull();
    expect(field('API key').value).toBe('');
  });

  it('keeps the hint when applying fails', async () => {
    invokeMock.mockImplementation((cmd: string) =>
      cmd === 'apply_config_link' ? Promise.reject('bad link') : Promise.resolve([]));
    render(BASE);
    type(field('Server URL'), 'https://other.example.test');
    await act(async () => { apply().click(); });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(unsaved()).not.toBeNull();
  });
});
