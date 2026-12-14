// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { forMac } from './forMac';

const catalogs = import.meta.glob('./locales/*/*.json', { eager: true, import: 'default' }) as Record<string, Record<string, unknown>>;
const strings = (o: unknown): string[] => (typeof o === 'string' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(strings) : []);
const orphans = (o: Record<string, unknown>): string[] => Object.entries(o).flatMap(([k, v]) => [
  ...(k.endsWith('_mac') && !(k.slice(0, -4) in o) ? [k] : []),
  ...(v && typeof v === 'object' ? orphans(v as Record<string, unknown>) : []),
]);

describe('the texts on a Mac', () => {
  it('says Mac, and takes the text meant for one', () => {
    expect(forMac({ a: { title: 'This PC', note: 'Use this PC.' }, tray: 'by the clock', tray_mac: 'in the menu bar' }))
      .toEqual({ a: { title: 'This Mac', note: 'Use this Mac.' }, tray: 'in the menu bar', tray_mac: 'in the menu bar' });
    expect(forMac({ a: 'Acest PC', b: 'ecranul acestui PC', c: 'Reception PC' }))
      .toEqual({ a: 'Acest Mac', b: 'ecranul acestui Mac', c: 'Reception PC' });
  });

  it('leaves nothing that is only true on a PC, in either language', () => {
    for (const [path, catalog] of Object.entries(catalogs)) {
      expect(orphans(catalog), path).toEqual([]);
      const left = strings(forMac(catalog)).filter(s => /\b(this|acest|acestui) PC\b|by the clock|l\u00e2ng\u0103 ceas|notification area/i.test(s));
      expect(left, path).toEqual([]);
    }
  });
});
