type Catalog = Record<string, unknown>;

/** The texts as a Mac says them: "This Mac" for "This PC", and `<key>_mac`
 *  instead of `<key>` where more than that is different. */
export function forMac(texts: Catalog): Catalog {
  return Object.fromEntries(Object.entries(texts).map(([key, text]) => {
    const said = texts[`${key}_mac`] ?? text;
    return [key, typeof said === 'string' ? said.replace(/\b(this|acest|acestui) PC\b/gi, '$1 Mac')
      : said && typeof said === 'object' && !Array.isArray(said) ? forMac(said as Catalog) : said];
  }));
}
