/** Shortcuts this computer keeps for itself, so they have to be sent by name. */
export const KEY_COMBOS = {
  ctrlAltDel: [['Control', 'ControlLeft'], ['Alt', 'AltLeft'], ['Delete', 'Delete']],
  windows: [['Meta', 'MetaLeft']],
  altTab: [['Alt', 'AltLeft'], ['Tab', 'Tab']],
} as const satisfies Record<string, ReadonlyArray<readonly [key: string, code: string]>>;

export type KeyCombo = keyof typeof KEY_COMBOS;

/** Presses the keys in order and lets go of them in reverse. */
export function sendKeyCombo(combo: KeyCombo, sendInput: (event: object) => void): void {
  const keys = KEY_COMBOS[combo];
  for (const [key, code] of keys) sendInput({ type: 'key_down', key, code });
  for (const [key, code] of [...keys].reverse()) sendInput({ type: 'key_up', key, code });
}
