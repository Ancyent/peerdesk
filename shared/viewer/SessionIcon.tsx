/** Line icons for connecting and the session, one stroke weight, coloured by the
 *  text around them. Always decorative: the control that holds one carries the
 *  name. */
const PATHS = {
  back: <path d="M15 5l-7 7 7 7" />,
  clipboard: <><rect x="5" y="4.5" width="14" height="16" rx="2" /><path d="M9 4.5V3h6v3H9zM9 11h6M9 15h4" /></>,
  expand: <path d="M4 10V4h6M20 14v6h-6" />,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  files: <path d="M7 20V5M3.5 8.5L7 5l3.5 3.5M17 4v15M13.5 15.5L17 19l3.5-3.5" />,
  hangUp: <path d="M6 6l12 12M18 6L6 18" />,
  keyboard: <path d="M4 15l8 5 8-5M4 5h16M4 10h16" />,
  keys: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8" /></>,
  laptop: <><rect x="4" y="5" width="16" height="11" rx="2" /><path d="M2 19h20" /></>,
  more: <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" strokeWidth="2.6" />,
  mute: <><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z" /><path d="M16 9.5l5 5M21 9.5l-5 5" /></>,
  picture: <><path d="M4 15a8 8 0 1 1 16 0" /><path d="M12 15l4-4.5" /><path d="M4 19h16" /></>,
  screen: <><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M9 20h6M12 16v4" /></>,
  sound: <><path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" /></>,
};

export type SessionIconName = keyof typeof PATHS;

export function SessionIcon({ name, size = 18 }: { name: SessionIconName; size?: number }) {
  return (
    <svg
      aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}
    >
      {PATHS[name]}
    </svg>
  );
}
