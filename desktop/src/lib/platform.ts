/** The Android build only views: its backend refuses `start_agent`. */
export const isAndroid = /android/i.test(navigator.userAgent);

/** Whether this machine can be controlled through this app. */
export const canHost = !isAndroid;

/** The system's name as people know it. */
export function systemName(agent = navigator.userAgent): string {
  if (/android/i.test(agent)) return 'Android';
  if (/windows/i.test(agent)) return 'Windows';
  if (/mac os/i.test(agent)) return 'macOS';
  return /linux/i.test(agent) ? 'Linux' : '–';
}

/** The system draws the window's buttons, and says what others may do here. */
export const isMac = systemName() === 'macOS';
