import { z } from "zod";

/**
 * Intraday last-traded prices for NSE symbols.
 *
 * NSE's own quote API is closed to servers (Akamai returns 403 to anything that
 * is not a browser session) and Yahoo's chart endpoint rate-limits after a
 * handful of calls, so the provider here is the public quote feed behind
 * groww.in. It needs no key or cookie, answers in ~80 ms, and covers microcaps
 * and ETFs that Yahoo does not carry.
 *
 * It is an undocumented endpoint, so nothing downstream depends on it staying
 * up: every caller treats a missing quote as "no live price" and falls back to
 * the last stored close (`lib/marketReprice.ts`) and then to the file itself.
 * Quotes are cached for 2 min in process, and each fetch also opts into Next's
 * shared Data Cache (60 s revalidate) so a cold serverless instance does not
 * re-fetch the whole portfolio. The request path waits at most 900 ms before
 * falling back to stored closes.
 */

const ENDPOINT =
  "https://groww.in/v1/api/stocks_data/v1/tr_live_prices/exchange/NSE/segment/CASH";

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const TIMEOUT_MS = 1_500;
const CACHE_TTL_MS = 120_000;
const DATA_CACHE_SECONDS = 60;
const QUOTE_BUDGET_MS = 900;
const CONCURRENCY = 16;

const numeric = z.union([z.number(), z.string()]);

const GrowwQuote = z.object({
  ltp: numeric.optional(),
  close: numeric.nullable().optional(),
  lastTradeTime: numeric.optional(),
});

export interface LiveQuote {
  /** Last traded price, in rupees. */
  ltp: number;
  /** Trade timestamp reported by the feed, when it carries one. */
  quotedAt: Date | null;
}

const cache = new Map<string, { quote: LiveQuote; at: number }>();

function toNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

async function fetchOne(symbol: string, timeoutMs: number): Promise<LiveQuote | null> {
  const url = `${ENDPOINT}/${encodeURIComponent(symbol)}/latest`;
  const res = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json" },
    signal: AbortSignal.timeout(Math.max(100, Math.floor(timeoutMs))),
    next: { revalidate: DATA_CACHE_SECONDS },
  });
  if (!res.ok) return null;

  const parsed = GrowwQuote.safeParse(await res.json());
  if (!parsed.success) return null;

  // `ltp` is the live price; `close` is yesterday's close, used only when a
  // scrip has not traded today at all.
  const ltp = toNumber(parsed.data.ltp);
  const close = toNumber(parsed.data.close);
  const price = ltp && ltp > 0 ? ltp : close && close > 0 ? close : null;
  if (price === null) return null;

  // The feed calls this "lastTradeTime" but ships epoch seconds.
  const seconds = toNumber(parsed.data.lastTradeTime);
  const quotedAt = seconds && seconds > 0 ? new Date(seconds * 1000) : null;

  return { ltp: price, quotedAt };
}

function freshFromMemory(key: string, now: number): LiveQuote | null {
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.quote;
  return null;
}

async function quoteFor(symbol: string, deadline: number): Promise<LiveQuote | null> {
  const key = symbol.trim().toUpperCase();
  if (!key) return null;

  const hit = freshFromMemory(key, Date.now());
  if (hit) return hit;

  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;

  try {
    const quote = await fetchOne(key, Math.min(TIMEOUT_MS, remaining));
    if (quote) cache.set(key, { quote, at: Date.now() });
    return quote;
  } catch {
    // Timeout, DNS, provider change: the caller falls back to the stored close.
    return null;
  }
}

function pruneMemoryCache(): void {
  if (cache.size <= 2_000) return;
  const cutoff = Date.now() - CACHE_TTL_MS;
  for (const [key, entry] of cache) if (entry.at < cutoff) cache.delete(key);
  if (cache.size <= 2_000) return;
  for (const key of cache.keys()) {
    if (cache.size <= 2_000) break;
    cache.delete(key);
  }
}

/**
 * Resolves as many live quotes as the provider gives us inside a short request
 * budget. Never throws: a symbol with no quote is simply absent from the map.
 */
export async function fetchLiveQuotes(symbols: string[]): Promise<Map<string, LiveQuote>> {
  const unique = [...new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const out = new Map<string, LiveQuote>();
  const now = Date.now();

  const toFetch: string[] = [];
  for (const symbol of unique) {
    const hit = freshFromMemory(symbol, now);
    if (hit) out.set(symbol, hit);
    else toFetch.push(symbol);
  }

  if (toFetch.length > 0) {
    const deadline = Date.now() + QUOTE_BUDGET_MS;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, toFetch.length) }, async () => {
      while (cursor < toFetch.length) {
        const symbol = toFetch[cursor++];
        const quote = await quoteFor(symbol, deadline);
        if (quote) out.set(symbol, quote);
      }
    });
    await Promise.all(workers);
  }

  pruneMemoryCache();
  return out;
}

/** IST calendar date (`YYYY-MM-DD`) of the newest quote, else of "now". */
export function quoteDate(quotes: Map<string, LiveQuote>): string {
  let newest: Date | null = null;
  for (const quote of quotes.values()) {
    if (quote.quotedAt && (!newest || quote.quotedAt > newest)) newest = quote.quotedAt;
  }
  const date = newest ?? new Date();
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
