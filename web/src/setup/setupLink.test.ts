import { describe, expect, it } from 'vitest';
import { appLink, joinUrl, systemOf, downloadsFor } from './setupLink';

const asset = (name: string) => ({ name, size: 1, browser_download_url: `https://x/${name}` });
const RELEASE = [
  'peerdesk-agent-windows-x86_64-v0.7.6.exe', 'peerdesk-agent-windows-x86_64-v0.7.6.exe.sig',
  'peerdesk-android-v0.7.6.apk', 'peerdesk-viewer-linux-v0.7.6-amd64.deb',
  'peerdesk-viewer-linux-v0.7.6-x86_64.rpm', 'peerdesk-viewer-linux-v0.7.6.AppImage',
  'peerdesk-viewer-linux-v0.7.6.AppImage.sig', 'peerdesk-viewer-macos-v0.7.6-universal.dmg',
  'peerdesk-viewer-windows-v0.7.6-portable.exe', 'peerdesk-viewer-windows-v0.7.6-x64-setup.exe',
  'peerdesk-viewer-windows-v0.7.6-x64-setup.exe.sig', 'peerdesk-viewer-windows-v0.7.6-x64.msi',
].map(asset);

describe('setup links', () => {
  it('points at this server, the token in the path', () => {
    expect(joinUrl('https://desk.example.com', 'AB12-CD34')).toBe('https://desk.example.com/join/AB12-CD34');
  });

  // The form the desktop app has read since 0.6: an older app given this
  // link by hand still enrols.
  it('opens the app with the server and the one-time token', () => {
    expect(appLink('https://desk.example.com:8443', 'AB12-CD34'))
      .toBe('peerdesk://setup?server=https%3A%2F%2Fdesk.example.com%3A8443&api_token=AB12-CD34');
  });
});

describe('systemOf', () => {
  it('tells the computers apart', () => {
    expect(systemOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0)).toBe('windows');
    expect(systemOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)', 0)).toBe('macos');
    expect(systemOf('Mozilla/5.0 (X11; Ubuntu; Linux x86_64)', 0)).toBe('linux');
  });

  // Android says "Linux" too, and an iPad says "Macintosh" with a touch screen.
  it('does not take a phone or a tablet for a computer', () => {
    expect(systemOf('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5)).toBe('phone');
    expect(systemOf('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', 5)).toBe('phone');
    expect(systemOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('phone');
  });

  it('admits it does not know', () => {
    expect(systemOf('Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)', 0)).toBe('linux');
    expect(systemOf('curl/8.0', 0)).toBeNull();
  });
});

describe('downloadsFor', () => {
  it('offers the app installer, not the agent, the portable copy or signatures', () => {
    expect(downloadsFor(RELEASE, 'windows').map(a => a.name)).toEqual(['peerdesk-viewer-windows-v0.7.6-x64-setup.exe']);
    expect(downloadsFor(RELEASE, 'macos').map(a => a.name)).toEqual(['peerdesk-viewer-macos-v0.7.6-universal.dmg']);
  });

  it('puts the Debian and Ubuntu package first on Linux', () => {
    expect(downloadsFor(RELEASE, 'linux').map(a => a.name)).toEqual([
      'peerdesk-viewer-linux-v0.7.6-amd64.deb', 'peerdesk-viewer-linux-v0.7.6-x86_64.rpm', 'peerdesk-viewer-linux-v0.7.6.AppImage',
    ]);
  });

  it('falls back to the MSI when a release has no setup.exe', () => {
    const msiOnly = RELEASE.filter(a => !/setup\.exe/.test(a.name));
    expect(downloadsFor(msiOnly, 'windows').map(a => a.name)).toEqual(['peerdesk-viewer-windows-v0.7.6-x64.msi']);
  });
});
