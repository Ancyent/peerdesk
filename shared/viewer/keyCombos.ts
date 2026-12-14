/** Shortcuts this computer keeps for itself, so they have to be sent by name. */
export const KEY_COMBOS = {
  ctrlAltDel: [['Control', 'ControlLeft'], ['Alt', 'AltLeft'], ['Delete', 'Delete']],
  windows: [['Meta', 'MetaLeft']],
  altTab: [['Alt', 'AltLeft'], ['Tab', 'Tab']],
  // For a Mac, which presses Command where it is told Ctrl (remoteKeys.ts).
  cmdSpace: [['Control', 'ControlLeft'], [' ', 'Space']],
  cmdTab: [['Control', 'ControlLeft'], ['Tab', 'Tab']],
  forceQuit: [['Control', 'ControlLeft'], ['Alt', 'AltLeft'], ['Escape', 'Escape']],
} as const satisfies Record<string, ReadonlyArray<readonly [key: string, code: string]>>;

export type KeyCombo = keyof typeof KEY_COMBOS;

/** The ones that mean something on the machine being viewed. */
export const combosFor = (toMac: boolean): readonly KeyCombo[] =>
  (toMac ? ['cmdSpace', 'cmdTab', 'forceQuit'] : ['ctrlAltDel', 'windows', 'altTab']);

/** Presses the keys in order and lets go of them in reverse. */
export function sendKeyCombo(combo: KeyCombo, sendInput: (event: object) => void): void {
  const keys = KEY_COMBOS[combo];
  for (const [key, code] of keys) sendInput({ type: 'key_down', key, code });
  for (const [key, code] of [...keys].reverse()) sendInput({ type: 'key_up', key, code });
}
