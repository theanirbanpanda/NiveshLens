import { query } from "./db";
import { resolveIsin } from "./retrieval";
import { stripInvisible } from "./security";

export interface VerifiedFilingHit {
  document: string;
  title: string;
  quarter: string;
  pageNumber: number;
  excerpt: string;
}

export interface VerifiedFilingSearch {
  status: "ok" | "unindexed";
  symbol: string;
  query: string;
  hits: VerifiedFilingHit[];
  note: string;
}

interface Row {
  id: string;
  ticker: string;
  quarter: string;
  page_number: number;
  content: string;
  doc_id: string | null;
  title: string | null;
}

const SEBI_NOTE = "SEBI non-advisory: verbatim filing excerpts only";

function ilikeEscape(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * Pure Postgres full-text/keyword search over already-indexed filing chunks.
 *
 * No embedding model and no filing fetch run here: a ticker without stored
 * chunks returns `unindexed` immediately. The excerpt is copied verbatim from
 * the chunk, with zero-width/bidi/control characters stripped, and the page
 * number comes from the row itself.
 */
export async function searchVerifiedFilings(args: {
  symbol: string;
  query: string;
  limit: number;
}): Promise<VerifiedFilingSearch> {
  const symbol = args.symbol.trim().toUpperCase();
  const text = args.query.trim();
  const limit = Math.min(8, Math.max(1, args.limit));

  const isin = await resolveIsin(symbol);
  if (!isin) {
    return {
      status: "unindexed",
      symbol,
      query: text,
      hits: [],
      note: `${symbol} is not indexed in NiveshLens filings. No live scrape was attempted. ${SEBI_NOTE}.`,
    };
  }

  const chunkCount = await query<{ n: number }>(
    `select count(*)::int as n from filing_chunks where isin = $1`,
    [isin],
  );
  if ((chunkCount[0]?.n ?? 0) === 0) {
    return {
      status: "unindexed",
      symbol,
      query: text,
      hits: [],
      note: `${symbol} has no indexed filing chunks. No live scrape was attempted. ${SEBI_NOTE}.`,
    };
  }

  // Full-text first. The ILIKE arm is a literal keyword fallback for queries
  // that reduce to stopwords in websearch_to_tsquery; both arms stay ISIN-
  // scoped, so evidence can never cross into another company's filing.
  const rows = await query<Row>(
    `with q as (select websearch_to_tsquery('english', $2) as tsq)
     select f.id::text as id, f.ticker, f.quarter, f.page_number, f.content, f.doc_id,
            (select i.title from indexed_stocks i where i.ticker = f.ticker limit 1) as title
       from filing_chunks f, q
      where f.isin = $1
        and (
          f.fts @@ q.tsq
          or f.content ilike '%' || $3 || '%' escape '\\'
        )
      order by (f.fts @@ q.tsq) desc,
               ts_rank_cd(f.fts, q.tsq) desc,
               f.page_number asc
      limit $4`,
    [isin, text, ilikeEscape(text), limit],
  );

  const hits: VerifiedFilingHit[] = rows.map((r) => ({
    document: r.doc_id ?? `${r.ticker}:${r.quarter}`,
    title: r.title ?? `${r.ticker} ${r.quarter}`,
    quarter: r.quarter,
    pageNumber: Number(r.page_number),
    excerpt: stripInvisible(r.content).trim(),
  }));

  return {
    status: "ok",
    symbol,
    query: text,
    hits,
    note:
      hits.length === 0
        ? `No verbatim chunk matched this query in ${symbol}'s indexed filings. ${SEBI_NOTE}.`
        : SEBI_NOTE,
  };
}
