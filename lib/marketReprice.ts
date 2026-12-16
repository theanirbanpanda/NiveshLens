import { query } from "./db";
import type { ParsedHolding } from "./types";

/**
 * Price overlays for a parsed holdings file.
 *
 * A broker export is a snapshot: its "Previous Closing Price" column stops
 * being true the moment the market moves. `/api/analyze-portfolio` therefore
 * rewrites only the price-derived fields (`ltp`, `currentValue`, `pnl`,
 * `pnlPct`) using, in order of preference:
 *
 *   1. a live intraday quote (`lib/liveQuotes.ts`);
 *   2. the newest stored NSE close in `eod_prices`, read here;
 *   3. nothing — the file's own numbers stay.
 *
 * `avgPrice` and `investedValue` are never touched, so cost basis survives and
 * every rupee still comes from `lib/riskEngine.ts` re-summing these rows.
 */

const EPSILON = 1e-9;
const round2 = (n: number) => Math.round((n + Math.sign(n) * EPSILON) * 100) / 100;

export interface Repriced {
  holdings: ParsedHolding[];
  /** Rows that received a market price. */
  priced: number;
  /** Symbols that kept their printed price because no price was available. */
  missing: string[];
}

/**
 * Rewrites the price fields of every row `priceFor` returns a price for, doing
 * the arithmetic exactly as the parser does for a fresh statement.
 */
export function applyPrices(
  holdings: ParsedHolding[],
  priceFor: (holding: ParsedHolding) => number | undefined,
): Repriced {
  const missing: string[] = [];
  let priced = 0;

  const repriced = holdings.map((h) => {
    const price = priceFor(h);
    if (price === undefined || !Number.isFinite(price) || price <= 0) {
      missing.push(h.symbol);
      return h;
    }
    priced += 1;
    const ltp = round2(price);
    const currentValue = round2(h.qty * ltp);
    const pnl = round2(currentValue - h.investedValue);
    const pnlPct = h.investedValue > 0 ? round2((pnl / h.investedValue) * 100) : 0;
    return { ...h, ltp, currentValue, pnl, pnlPct };
  });

  return { holdings: repriced, priced, missing };
}

export interface EodRepricing extends Repriced {
  /** Trade date of the closes that were applied, ISO `YYYY-MM-DD`. */
  asOfDate: string;
}

interface CloseRow {
  isin: string;
  close: string;
  trade_date: string;
}

/**
 * Fallback when no live quote is available: the newest stored close per ISIN.
 * A holding with no stored close keeps its statement price and is reported in
 * `missing`; when nothing is stored the caller keeps the file untouched.
 */
export async function repriceFromLatestClose(
  holdings: ParsedHolding[],
): Promise<EodRepricing | null> {
  const isins = [...new Set(holdings.map((h) => h.isin).filter(Boolean))];
  if (isins.length === 0) return null;

  const rows = await query<CloseRow>(
    `select distinct on (isin) isin, close::text as close, trade_date::text as trade_date
       from eod_prices
      where isin = any($1::text[]) and close is not null and close > 0
      order by isin, trade_date desc`,
    [isins],
  );
  if (rows.length === 0) return null;

  // One valuation date for the whole portfolio: a stale close from a suspended
  // scrip would silently mix dates under a single "as on".
  const asOfDate = rows.reduce((latest, row) => (row.trade_date > latest ? row.trade_date : latest), rows[0].trade_date);

  const closes = new Map<string, number>();
  for (const row of rows) {
    if (row.trade_date !== asOfDate) continue;
    const close = Number(row.close);
    if (Number.isFinite(close) && close > 0) closes.set(row.isin, close);
  }
  if (closes.size === 0) return null;

  const repriced = applyPrices(holdings, (h) => (h.isin ? closes.get(h.isin) : undefined));
  if (repriced.priced === 0) return null;

  return { ...repriced, asOfDate };
}
