// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ state: vi.fn(), latest: vi.fn() }));
vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/client')>();
  return {
    ...real,
    api: {
      ...real.api,
      tokens: { ...real.api.tokens, state: mocks.state },
      releases: { latest: mocks.latest },
    },
  };
});

import i18n from '../i18n';
import { JoinPage } from './JoinPage';

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const asset = (name: string) => ({ name, size: 5_000_000, browser_download_url: `https://desk.example.com/dl/${name}` });
let root: Root;
let host: HTMLDivElement;

async function open(userAgent = WINDOWS) {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(<JoinPage token="AB12-CD34" />); });
}
const text = () => host.textContent ?? '';
const links = () => [...host.querySelectorAll('a')].map(a => a.getAttribute('href'));

beforeEach(async () => {
  await i18n.changeLanguage('en');
  mocks.state.mockReset().mockResolvedValue({ state: 'valid', name: "Mum's laptop", expires_at: '2026-12-23T10:00:00Z' });
  mocks.latest.mockReset().mockResolvedValue({
    tag_name: 'v0.7.7', html_url: '', assets: [
      asset('peerdesk-agent-windows-x86_64-v0.7.7.exe'), asset('peerdesk-viewer-windows-v0.7.7-x64-setup.exe'),
      asset('peerdesk-viewer-windows-v0.7.7-portable.exe'), asset('peerdesk-viewer-macos-v0.7.7-universal.dmg'),
    ],
  });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe('JoinPage', () => {
  it('offers this computer the installer, then opens the app with the link', async () => {
    await open();
    expect(mocks.state).toHaveBeenCalledWith('AB12-CD34');
    expect(text()).toContain("Mum's laptop");
    expect(links()).toEqual([
      'https://desk.example.com/dl/peerdesk-viewer-windows-v0.7.7-x64-setup.exe',
      `peerdesk://setup?server=${encodeURIComponent(window.location.origin)}&api_token=AB12-CD34`,
    ]);
  });

  it('says a used link is used, and offers nothing to install', async () => {
    mocks.state.mockResolvedValue({ state: 'used', name: null, expires_at: null });
    await open();
    expect(text()).toContain('already used');
    expect(links()).toEqual([]);
  });

  it('sends a phone to the computer instead', async () => {
    await open('Mozilla/5.0 (Linux; Android 14; Pixel 8)');
    expect(text()).toContain('Open this link on the computer');
    expect(links()).toEqual([]);
  });

  it('lets someone pick another computer than the one detected', async () => {
    await open();
    const mac = [...host.querySelectorAll('button')].find(b => b.textContent === 'Mac')!;
    await act(async () => { mac.click(); });
    expect(links()[0]).toBe('https://desk.example.com/dl/peerdesk-viewer-macos-v0.7.7-universal.dmg');
  });
});
