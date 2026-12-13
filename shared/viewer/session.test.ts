import { describe, it, expect } from 'vitest';
import { displayToShow } from './displayToShow';
import { orderedDisplays } from './displays';
import { sendKeyCombo } from './keyCombos';
import { failureOf } from './viewerErrors';
import { isVerticalToolbar, sessionFlexDirection, toToolbarPosition, TOOLBAR_POSITIONS } from './toolbarPosition';

const d = (index: number, is_primary = false) => ({ index, width: 1920, height: 1080, is_primary });

describe('displayToShow', () => {
  it('starts on the main screen, and a session that came back stays where it was', () => {
    expect(displayToShow([d(0), d(1, true)], null)).toBe(1);
    expect(displayToShow([d(0), d(1, true)], 0)).toBe(0);
  });
  it('falls back when the screen it showed is gone, or none is the main one', () => {
    expect(displayToShow([d(0), d(1, true)], 2)).toBe(1);
    expect(displayToShow([d(3)], null)).toBe(3);
    expect(displayToShow([], 1)).toBeNull();
  });
  it('numbers the main screen first', () => {
    expect(orderedDisplays([d(0), d(1), d(2, true)]).map(x => x.index)).toEqual([2, 0, 1]);
  });
});

describe('sendKeyCombo', () => {
  it('lets go of the keys in reverse, so none stays pressed', () => {
    const sent: object[] = [];
    sendKeyCombo('ctrlAltDel', e => sent.push(e));
    expect(sent.map(e => `${(e as { type: string }).type}:${(e as { code: string }).code}`)).toEqual([
      'key_down:ControlLeft', 'key_down:AltLeft', 'key_down:Delete',
      'key_up:Delete', 'key_up:AltLeft', 'key_up:ControlLeft',
    ]);
  });
});

describe('failureOf', () => {
  it('tells a person saying no from a machine that went away', () => {
    expect(failureOf({ type: 'denied', reason: 'Host not connected' })).toMatchObject({ kind: 'notAnswering', retryable: true });
    expect(failureOf({ type: 'denied', reason: 'Host denied the connection' })).toMatchObject({ kind: 'declined', retryable: false });
    expect(failureOf({ type: 'denied' }).kind).toBe('declined');
  });
  it('never retries by itself what only a person can change', () => {
    for (const code of ['auth_failed', 'ticket_required']) {
      expect(failureOf({ type: 'error', code }).retryable, code).toBe(false);
    }
  });
  it('keeps an unknown code for support', () => {
    expect(failureOf({ type: 'error', code: 'brand_new' })).toMatchObject({ kind: 'other', code: 'brand_new', retryable: false });
  });
});

describe('toolbar position', () => {
  it('keeps the four edges and reads anything else as the top', () => {
    for (const p of TOOLBAR_POSITIONS) expect(toToolbarPosition(p)).toBe(p);
    for (const v of ['', undefined, null, 'middle', 'Left', 1]) expect(toToolbarPosition(v)).toBe('top');
  });
  it('puts the bar on the chosen edge while it stays first in the DOM', () => {
    expect(TOOLBAR_POSITIONS.map(sessionFlexDirection)).toEqual(['column', 'row', 'column-reverse', 'row-reverse']);
    expect(TOOLBAR_POSITIONS.filter(isVerticalToolbar)).toEqual(['left', 'right']);
  });
});
