/** The Android build only views: its backend refuses `start_agent`. */
export const isAndroid = /android/i.test(navigator.userAgent);

/** Whether this machine can be controlled through this app. */
export const canHost = !isAndroid;
