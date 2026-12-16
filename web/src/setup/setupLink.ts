/** A setup link: a page on this server that gets PeerDesk onto someone's
 *  computer and joins it to the account, without them typing anything. */

export interface DownloadAsset { name: string; size: number; browser_download_url: string }

/** What the person is sent. */
export const joinUrl = (origin: string, token: string) => `${origin}/join/${token}`;

/** What the app opens. The same link Settings › Account has always taken by
 *  hand, so an app too old to open it still enrols when it is pasted there. */
export const appLink = (origin: string, token: string) =>
  `peerdesk://setup?server=${encodeURIComponent(origin)}&api_token=${encodeURIComponent(token)}`;

export type Computer = 'windows' | 'macos' | 'linux';

/** The computer this page is open on; `phone` for phones and tablets, which
 *  cannot be joined yet. An iPad says it is a Mac, but has a touch screen. */
export function systemOf(userAgent: string, touchPoints: number): Computer | 'phone' | null {
  if (/android|iphone|ipad|ipod/i.test(userAgent)) return 'phone';
  if (/macintosh|mac os x/i.test(userAgent)) return touchPoints > 1 ? 'phone' : 'macos';
  if (/windows/i.test(userAgent)) return 'windows';
  if (/linux|x11|cros/i.test(userAgent)) return 'linux';
  return null;
}

const APP: Record<Computer, RegExp[]> = {
  // The installer first: it puts PeerDesk in the Start menu and keeps it up to date.
  windows: [/viewer.*setup\.exe$/i, /viewer.*\.msi$/i],
  macos: [/\.dmg$/i],
  linux: [/viewer.*\.deb$/i, /viewer.*\.rpm$/i, /viewer.*\.appimage$/i],
};

/** The app to install on this computer, best first. Never the agent, the
 *  portable copy or an updater's signature. On Windows one installer is
 *  enough; Linux gets one per kind of package. */
export function downloadsFor<A extends DownloadAsset>(assets: A[], computer: Computer): A[] {
  const found = APP[computer]
    .map(pattern => assets.find(a => pattern.test(a.name)))
    .filter((a): a is A => a !== undefined);
  return computer === 'windows' ? found.slice(0, 1) : found;
}
