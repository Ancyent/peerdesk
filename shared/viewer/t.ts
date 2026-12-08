/** The translate function each app hands its shared viewer pieces. Keys are
 *  full `viewer:...` keys, each app owns the catalogs behind them. */
export type T = (key: string, vars?: Record<string, unknown>) => string;
