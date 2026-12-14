import type { KeyEventOut } from './stickyKeys';

/** This person sits at a Mac: their shortcuts are on Command, not Ctrl. */
export const isMac = typeof navigator !== 'undefined' && /mac os x|macintosh/i.test(navigator.userAgent) && !/iphone|ipad/i.test(navigator.userAgent);

export interface KeyLike { key: string; code: string; metaKey: boolean }

export interface KeyRules {
  /** The keyboard here is a Mac's. */
  fromMac: boolean;
  /** The other machine is a Mac. */
  toMac: boolean;
  /** Command counts as Ctrl on a machine that is not a Mac. */
  cmdAsCtrl: boolean;
}

const MODIFIER = /^(Meta|Control|Alt|Shift)/;
const CROSSED: Record<string, string> = {
  Meta: 'Control', MetaLeft: 'ControlLeft', MetaRight: 'ControlRight',
  Control: 'Meta', ControlLeft: 'MetaLeft', ControlRight: 'MetaRight',
};
const cross = (name: string) => CROSSED[name] ?? name;

/** What every Mac app does with these is the Mac's: quit, hide, minimize. */
const STAYS_HERE = new Set(['q', 'h', 'm']);

/** Typed with Option, and not an Alt shortcut in disguise: Option+F on a US
 *  keyboard gives "\u0192" and is meant as Alt+F, but nobody presses Option+L for
 *  "@" to say Alt+L. So: the signs of a PC keyboard, the euro, and the letters
 *  Central European keyboards keep there, less the few a US one has too. */
const WRITTEN_WITH_OPTION = /^[!-/:-@[-`{-~\u20ac\u00e2\u00ee\u0100-\u0130\u0132-\u0151\u0154-\u017f\u0218-\u021b]$/;

/** Turns the keys pressed here into what the other machine is told.
 *
 *  It remembers what is down there, for two reasons. A key must come up as the
 *  one that went down, whatever the rules say by then. And some never come up
 *  here: macOS tells nobody about a key let go while Command is held, and a
 *  window left with Alt+Tab or Command+Tab hears nothing more. Without a key-up
 *  the other machine would go on holding Ctrl, or repeating a letter. */
export class RemoteKeys {
  private down = new Map<string, { key: string; code: string }>();
  /** Held here, but let go of there so that a character could be typed. */
  private lifted = new Map<string, { key: string; code: string }>();

  /** Null when the key belongs to this computer and must not be taken. */
  press(e: KeyLike, rules: KeyRules): KeyEventOut[] | null {
    const modifier = MODIFIER.test(e.key);
    const command = rules.fromMac && e.metaKey && !modifier;
    if (command && !this.holds('Shift') && STAYS_HERE.has(e.key.toLowerCase())) return null;
    const id = this.id(e);
    const written = !modifier && !command && this.writes(e.key, rules);
    // By its letter alone: where the key is says nothing about what it writes
    // on the other machine's layout.
    const sent = written ? { key: e.key, code: '' } : this.named(e, rules);
    const before = modifier ? [] : written ? this.lift(rules) : this.putBack();
    if (modifier) this.lifted.delete(id);
    const old = this.down.get(id);
    // Repeating, it became another key: Option was let go of meanwhile.
    if (old && old.code !== sent.code) before.push({ type: 'key_up', ...old });
    if (command) {
      // Its key-up will not be heard: let go at once. Held, it repeats.
      this.down.delete(id);
      return [...before, { type: 'key_down', ...sent }, { type: 'key_up', ...sent }];
    }
    this.down.set(id, sent);
    return [...before, { type: 'key_down', ...sent }];
  }

  release(e: KeyLike, rules: KeyRules): KeyEventOut[] {
    const id = this.id(e);
    const sent = this.down.get(id);
    this.down.delete(id);
    this.lifted.delete(id);
    const up = sent ? [{ type: 'key_up' as const, ...sent }] : [];
    // What was held when Command went down came up unheard.
    const unheard = rules.fromMac && e.key === 'Meta' ? this.take(([, k]) => !MODIFIER.test(k.key)) : [];
    return [...unheard, ...up];
  }

  /** Lets go of everything, for when no more keys will be heard. */
  releaseAll(): KeyEventOut[] {
    this.lifted.clear();
    return this.take(() => true);
  }

  private holds(key: string) {
    return [this.down, this.lifted].some(m => [...m.values()].some(k => k.key === key));
  }

  /** Whether the key types a character with the help of AltGr or Option, where
   *  the other machine would see a shortcut. Between PCs AltGr is AltGr, and
   *  between Macs Option is Option. */
  private writes(key: string, rules: KeyRules) {
    if ([...key].length !== 1) return false;
    if (!rules.fromMac) return rules.toMac && this.holds('AltGraph') && key !== ' ';
    return !rules.toMac && this.holds('Alt') && !this.holds('Control') && !this.holds('Meta') && WRITTEN_WITH_OPTION.test(key);
  }

  /** Lets go of what the character was typed with. AltGr is Ctrl and Alt. */
  private lift(rules: KeyRules): KeyEventOut[] {
    const held = [...this.down].filter(([, k]) => k.key === 'Alt' || (!rules.fromMac && (k.key === 'AltGraph' || k.key === 'Control')));
    for (const [id, k] of held) { this.down.delete(id); this.lifted.set(id, k); }
    const up = held.reverse().map(([, k]) => ({ type: 'key_up' as const, ...k }));
    // Alt pressed and let go by itself opens the menu on Windows. With another
    // key in between it does not.
    const ctrl = { key: 'Control', code: 'ControlLeft' };
    return up.length && !rules.toMac ? [{ type: 'key_down', ...ctrl }, { type: 'key_up', ...ctrl }, ...up] : up;
  }

  /** The next key is a shortcut again. */
  private putBack(): KeyEventOut[] {
    const back = [...this.lifted];
    this.lifted.clear();
    for (const [id, k] of back) this.down.set(id, k);
    return back.map(([, k]) => ({ type: 'key_down', ...k }));
  }

  private take(which: (entry: [string, { key: string; code: string }]) => boolean): KeyEventOut[] {
    const taken = [...this.down].filter(which).reverse();
    for (const [id] of taken) this.down.delete(id);
    return taken.map(([, k]) => ({ type: 'key_up', ...k }));
  }

  private id(e: KeyLike) { return e.code || `key:${e.key}`; }

  private named({ key, code }: KeyLike, rules: KeyRules) {
    // A Mac being viewed crosses Ctrl and Command itself, so that the Ctrl+C of
    // a PC keyboard copies there. From another Mac that has to be undone.
    const crossed = rules.toMac ? rules.fromMac : rules.fromMac && rules.cmdAsCtrl && key === 'Meta';
    return crossed ? { key: cross(key), code: cross(code) } : { key, code };
  }
}
