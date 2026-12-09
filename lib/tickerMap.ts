import mapJson from "../data/isin-bse-map.json";

/**
 * Static ISIN / NSE -> BSE resolution.
 *
 * The map is generated once from the public NSE EQUITY_L.csv and the BSE/NSE
 * MasterEquity list. Nothing here is fetched at request time: a symbol either
 * resolves to a real BSE scrip code or it does not. This is what lets the
 * automations fall back to BSE Reg-30 announcements without guessing.
 */

interface StockEntry {
  nse: string;
  isin: string;
  name: string;
  bse: string | null;
}

interface MapFile {
  generatedAt: string;
  source: string;
  count: number;
  stocks: Record<string, StockEntry>;
  byIsin: Record<string, string>;
  byBse: Record<string, string>;
}

const MAP = mapJson as MapFile;

export interface ResolvedTicker {
  /** Uppercase NSE symbol. */
  symbol: string;
  /** Canonical listed name from the exchange master. */
  name: string;
  isin: string | null;
  bseCode: string | null;
  /** Screener slug candidates, best first. */
  screenerSlugs: string[];
  /** False when the symbol is not in the exchange master at all. */
  known: boolean;
}

/** Screener uses the NSE symbol in the URL; `&` and spaces need rewriting. */
function screenerSlug(symbol: string): string {
  return symbol.replace(/&/g, "-").replace(/\s+/g, "-").toUpperCase();
}

export function resolveTicker(raw: string): ResolvedTicker {
  const symbol = raw.trim().toUpperCase();
  const entry = MAP.stocks[symbol] ?? null;
  const slugs = new Set<string>();
  if (entry) slugs.add(screenerSlug(entry.nse));
  // A BSE scrip code is a stable fallback when Screener does not recognise the
  // NSE symbol (renamed companies, special characters).
  if (entry?.bse) slugs.add(entry.bse);
  if (!entry) slugs.add(screenerSlug(symbol));

  return {
    symbol: entry?.nse ?? symbol,
    name: entry?.name ?? symbol,
    isin: entry?.isin ?? null,
    bseCode: entry?.bse ?? null,
    screenerSlugs: [...slugs],
    known: Boolean(entry),
  };
}

export function resolveByIsin(isin: string): ResolvedTicker | null {
  const symbol = MAP.byIsin[isin.trim().toUpperCase()];
  return symbol ? resolveTicker(symbol) : null;
}

export function resolveByBse(code: string): ResolvedTicker | null {
  const symbol = MAP.byBse[code.trim()];
  return symbol ? resolveTicker(symbol) : null;
}

export function mapMetadata(): { generatedAt: string; source: string; count: number } {
  return { generatedAt: MAP.generatedAt, source: MAP.source, count: MAP.count };
}
