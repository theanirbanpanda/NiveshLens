import { query, isDatabaseUnavailable } from "./db";
import type { StockBrief } from "./agents";
import type { Announcement, Fundamentals, FilingLink } from "./fetcher";

/**
 * Typed access to the on-demand index and the brief cache.
 *
 * The sample portfolio must open a brief in under 200 ms, so every read path is a
 * single primary-key lookup. Expensive work (Screener, PDF, embeddings, models)
 * happens only in `ingestOnDemand` / `scripts/precompute-briefs.ts`.
 */

export interface StockIntelPayload {
  status: "ok" | "partial";
  ticker: string;
  company: string;
  quarter: string;
  source: {
    title: string;
    url: string;
    kind: "transcript" | "presentation";
    parseMethod: "native" | "ocr";
    pages: number;
    chunks: number;
  };
  fundamentals: Fundamentals | null;
  filings: FilingLink[];
  announcements: Announcement[];
  brief: StockBrief | null;
  briefError?: string;
  cachedAt: string;
  warnings: string[];
}

export interface CachedIntelRow {
  ticker: string;
  quarter: string | null;
  payload: StockIntelPayload;
  updatedAt: string;
}

export async function readBriefCache(ticker: string): Promise<CachedIntelRow | null> {
  try {
    const rows = await query<{ ticker: string; quarter: string | null; payload: StockIntelPayload; updated_at: string }>(
      `select ticker, quarter, payload, updated_at::text as updated_at
         from brief_cache where ticker = $1`,
      [ticker.toUpperCase()],
    );
    const row = rows[0];
    if (!row) return null;
    return { ticker: row.ticker, quarter: row.quarter, payload: row.payload, updatedAt: row.updated_at };
  } catch (err) {
    if (isDatabaseUnavailable(err)) throw err;
    return null;
  }
}

export async function writeBriefCache(payload: StockIntelPayload): Promise<void> {
  await query(
    `insert into brief_cache (ticker, quarter, payload, updated_at)
     values ($1,$2,$3::jsonb, now())
     on conflict (ticker) do update set quarter = excluded.quarter, payload = excluded.payload, updated_at = now()`,
    [payload.ticker, payload.quarter, JSON.stringify(payload)],
  );
}

export interface IntelSummary {
  ticker: string;
  company: string | null;
  quarter: string | null;
  fundamentals: Fundamentals | null;
  brief: StockBrief | null;
  announcements: Announcement[];
  updatedAt: string;
}

/** Read only the fields needed by the portfolio-wide risk aggregation. */
export async function readIntelSummaries(tickers: string[]): Promise<Map<string, IntelSummary>> {
  const upper = [...new Set(tickers.map((t) => t.toUpperCase()))].filter(Boolean);
  if (upper.length === 0) return new Map();
  const rows = await query<{
    ticker: string;
    company: string | null;
    quarter: string | null;
    fundamentals: Fundamentals | null;
    brief: StockBrief | null;
    announcements: Announcement[] | null;
    updated_at: string;
  }>(
    `select i.ticker, i.company, i.quarter,
            i.fundamentals,
            (b.payload->'brief') as brief,
            (i.filings) as announcements,
            coalesce(b.updated_at, i.updated_at)::text as updated_at
       from indexed_stocks i
       left join brief_cache b on b.ticker = i.ticker
      where i.ticker = any($1::text[])`,
    [upper],
  );
  const map = new Map<string, IntelSummary>();
  for (const r of rows) {
    map.set(r.ticker.toUpperCase(), {
      ticker: r.ticker,
      company: r.company,
      quarter: r.quarter,
      fundamentals: r.fundamentals,
      brief: r.brief,
      announcements: r.announcements ?? [],
      updatedAt: r.updated_at,
    });
  }
  return map;
}

/** Fundamentals-only lookup used by the deterministic risk engine. */
export async function fundamentalsForTickers(
  tickers: string[],
): Promise<Record<string, { pe?: number | null; promoter?: Fundamentals["promoter"] }>> {
  const upper = [...new Set(tickers.map((t) => t.toUpperCase()))].filter(Boolean);
  if (upper.length === 0) return {};
  const rows = await query<{ ticker: string; fundamentals: Fundamentals | null }>(
    `select ticker, fundamentals from indexed_stocks where ticker = any($1::text[])`,
    [upper],
  );
  const out: Record<string, { pe?: number | null; promoter?: Fundamentals["promoter"] }> = {};
  for (const r of rows) {
    if (!r.fundamentals) continue;
    out[r.ticker.toUpperCase()] = {
      pe: r.fundamentals.pe,
      promoter: r.fundamentals.promoter,
    };
  }
  return out;
}
