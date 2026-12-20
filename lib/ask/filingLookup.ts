import { query } from "../db";
import { instrumentBySymbol } from "../instrumentResolver";
import { stripInvisible } from "../security";

/**
 * Deterministic Postgres full-text/keyword search over stored filing chunks.
 *
 * Deliberately separate from lib/filingSearch.ts: that module imports
 * lib/retrieval.ts, which imports the embedding client. The portfolio Ask path
 * must stay embedding-free, so this lookup talks only to Postgres.
 */

export interface FilingLookupHit {
  symbol: string;
  title: string;
  quarter: string;
  pageNumber: number;
  sourceUrl: string;
  excerpt: string;
}

function ilikeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

async function isinForSymbol(symbol: string): Promise<string | null> {
  // indexed_stocks has no ISIN column; resolve through the canonical
  // instrument master first, then fall back to an already-indexed chunk.
  const inst = await instrumentBySymbol(symbol);
  if (inst?.isin) return inst.isin;
  const rows = await query<{ isin: string }>(
    `select isin from filing_chunks where ticker = $1 and isin is not null limit 1`,
    [symbol.toUpperCase()],
  );
  return rows[0]?.isin ?? null;
}

export async function lookupFilingChunks(symbolRaw: string, terms: string[], limit = 4): Promise<FilingLookupHit[]> {
  const symbol = symbolRaw.trim().toUpperCase();
  if (!symbol) return [];
  const isin = await isinForSymbol(symbol);
  if (!isin) return [];
  const cleanTerms = terms.map((t) => t.trim()).filter((t) => t.length >= 2);
  const ftsQuery = cleanTerms.length > 0 ? cleanTerms.slice(0, 8).join(" OR ") : symbol;
  const likeTerm = cleanTerms[0] ?? symbol;
  const rows = await query<{
    ticker: string;
    quarter: string;
    page_number: number;
    content: string;
    doc_id: string | null;
    title: string | null;
    source_url: string | null;
  }>(
    `with q as (select websearch_to_tsquery('english', $2) as tsq)
     select f.ticker, f.quarter, f.page_number, f.content, f.doc_id,
            i.title, i.source_url
       from filing_chunks f, q
       left join lateral (
         select title, source_url from indexed_stocks where ticker = f.ticker limit 1
       ) i on true
      where f.isin = $1
        and (
          f.fts @@ q.tsq
          or f.content ilike '%' || $3 || '%' escape '\\'
        )
      order by (f.fts @@ q.tsq) desc,
               ts_rank_cd(f.fts, q.tsq) desc,
               f.page_number asc
      limit $4`,
    [isin, ftsQuery, ilikeEscape(likeTerm), Math.min(8, Math.max(1, limit))],
  );
  return rows.map((r) => ({
    symbol,
    title: r.title ?? `${symbol} ${r.quarter}`,
    quarter: r.quarter,
    pageNumber: Number(r.page_number),
    sourceUrl: r.source_url ?? "",
    excerpt: stripInvisible(r.content).trim(),
  }));
}
