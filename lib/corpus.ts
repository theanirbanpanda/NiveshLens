import manifestJson from "../scripts/corpus-manifest.json";
import { query } from "./db";
import { toPgVector } from "./embeddings";

/**
 * Corpus metadata lives in two places:
 *   - the curated manifest (the pre-indexed filings shipped with the corpus), and
 *   - `indexed_stocks`, written by the on-demand pipeline.
 *
 * Neither stores the filing text; chunk/page counts come from Postgres. The
 * exact source document for every citation is resolved here.
 */

export interface ManifestEntry {
  ticker: string;
  company: string;
  quarter: string;
  title: string;
  sourceUrl: string;
  file: string;
}

export interface DocumentMeta extends ManifestEntry {
  pages: number;
  chunkCount: number;
  sourceKind?: string;
  fundamentals?: unknown;
  filings?: unknown;
}

const MANIFEST = manifestJson as ManifestEntry[];

interface CountRow {
  ticker: string;
  quarter: string;
  pages: number;
  chunks: number;
}

interface IndexedRow {
  ticker: string;
  company: string | null;
  quarter: string | null;
  title: string | null;
  source_url: string | null;
  source_kind: string | null;
  pages: number | null;
  chunk_count: number | null;
  fundamentals: unknown;
  filings: unknown;
  status: string;
}

function key(ticker: string, quarter: string) {
  return `${ticker.toUpperCase()}|${quarter}`;
}

async function counts(): Promise<Map<string, { pages: number; chunks: number }>> {
  const rows = await query<CountRow>(
    `select ticker, quarter, max(page_number)::int as pages, count(*)::int as chunks
       from filing_chunks
      group by ticker, quarter`,
  );
  const map = new Map<string, { pages: number; chunks: number }>();
  for (const r of rows) {
    map.set(key(r.ticker, r.quarter), { pages: Number(r.pages), chunks: Number(r.chunks) });
  }
  return map;
}

async function indexedRows(): Promise<Map<string, IndexedRow>> {
  const rows = await query<IndexedRow>(
    `select ticker, company, quarter, title, source_url, source_kind, pages, chunk_count,
            fundamentals, filings, status
       from indexed_stocks`,
  );
  return new Map(rows.map((r) => [r.ticker.toUpperCase(), r]));
}

export async function listDocuments(): Promise<DocumentMeta[]> {
  const [byKey, indexed] = await Promise.all([counts(), indexedRows()]);
  const out = new Map<string, DocumentMeta>();

  for (const entry of MANIFEST) {
    const c = byKey.get(key(entry.ticker, entry.quarter));
    const live = indexed.get(entry.ticker.toUpperCase());
    const pages = c?.pages ?? (live?.pages ?? 0);
    const chunks = c?.chunks ?? 0;
    if (chunks === 0) continue;
    out.set(key(entry.ticker, entry.quarter), {
      ...entry,
      pages,
      chunkCount: chunks,
      sourceKind: live?.source_kind ?? "transcript",
      fundamentals: live?.fundamentals ?? null,
      filings: live?.filings ?? null,
    });
  }

  for (const row of indexed.values()) {
    if (!row.quarter || row.status !== "indexed") continue;
    const c = byKey.get(key(row.ticker, row.quarter));
    if (!c || c.chunks === 0) continue;
    if (out.has(key(row.ticker, row.quarter))) continue;
    out.set(key(row.ticker, row.quarter), {
      ticker: row.ticker,
      company: row.company ?? row.ticker,
      quarter: row.quarter,
      title: row.title ?? `${row.ticker} earnings call`,
      sourceUrl: row.source_url ?? "",
      file: "",
      pages: c.pages || Number(row.pages ?? 0),
      chunkCount: c.chunks,
      sourceKind: row.source_kind ?? "transcript",
      fundamentals: row.fundamentals ?? null,
      filings: row.filings ?? null,
    });
  }

  return [...out.values()];
}

export async function getDocument(ticker: string): Promise<DocumentMeta | null> {
  const upper = ticker.toUpperCase();
  const entry = MANIFEST.find((m) => m.ticker.toUpperCase() === upper) ?? null;

  const [countRows, indexedRows] = await Promise.all([
    query<CountRow>(
      `select ticker, quarter, max(page_number)::int as pages, count(*)::int as chunks
         from filing_chunks
        where ticker = $1
        group by ticker, quarter`,
      [upper],
    ),
    query<IndexedRow>(
      `select ticker, company, quarter, title, source_url, source_kind, pages, chunk_count,
              fundamentals, filings, status
         from indexed_stocks
        where ticker = $1`,
      [upper],
    ),
  ]);

  const byKey = new Map<string, { pages: number; chunks: number }>();
  for (const r of countRows) {
    byKey.set(key(r.ticker, r.quarter), { pages: Number(r.pages), chunks: Number(r.chunks) });
  }
  const live = indexedRows[0];

  if (entry) {
    const c = byKey.get(key(entry.ticker, entry.quarter));
    if (c && c.chunks > 0) {
      return {
        ...entry,
        pages: c.pages,
        chunkCount: c.chunks,
        sourceKind: live?.source_kind ?? "transcript",
        fundamentals: live?.fundamentals ?? null,
        filings: live?.filings ?? null,
      };
    }
  }

  if (live && live.quarter && live.status === "indexed") {
    const c = byKey.get(key(live.ticker, live.quarter));
    if (c && c.chunks > 0) {
      return {
        ticker: live.ticker,
        company: live.company ?? live.ticker,
        quarter: live.quarter,
        title: live.title ?? `${live.ticker} earnings call`,
        sourceUrl: live.source_url ?? "",
        file: "",
        pages: c.pages || Number(live.pages ?? 0),
        chunkCount: c.chunks,
        sourceKind: live.source_kind ?? "transcript",
        fundamentals: live.fundamentals ?? null,
        filings: live.filings ?? null,
      };
    }
  }

  return null;
}

export async function indexedTickers(): Promise<Set<string>> {
  const rows = await query<{ ticker: string }>(
    `select distinct ticker from filing_chunks
     union
     select ticker from indexed_stocks where status = 'indexed' and chunk_count > 0`,
  );
  return new Set(rows.map((r) => r.ticker.toUpperCase()));
}

export function manifestEntry(ticker: string): ManifestEntry | null {
  return MANIFEST.find((m) => m.ticker.toUpperCase() === ticker.toUpperCase()) ?? null;
}

export function manifest(): ManifestEntry[] {
  return MANIFEST;
}

export interface IndexedStockSource {
  ticker: string;
  company: string | null;
  quarter: string | null;
  title: string | null;
  source_url: string | null;
  source_kind: string | null;
  pages: number | null;
  chunk_count: number;
  fundamentals: unknown;
  filings: unknown;
  status: string;
  last_error?: string | null;
  retry_after?: string | null;
  last_accessed_at: string;
  updated_at: string;
}

/** Raw indexed_stocks lookup for dynamic retrieval and the brief cache. */
export async function indexedStock(ticker: string): Promise<IndexedStockSource | null> {
  const rows = await query<IndexedStockSource>(
    `select ticker, company, quarter, title, source_url, source_kind, pages, chunk_count,
            fundamentals, filings, status, last_error, retry_after::text as retry_after,
            last_accessed_at::text as last_accessed_at, updated_at::text as updated_at
       from indexed_stocks where ticker = $1`,
    [ticker.toUpperCase()],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-ISIN semantic query cache
// ─────────────────────────────────────────────────────────────────────────────
export interface CachedAnswer {
  question: string;
  answer: unknown;
  provider: string | null;
  similarity: number;
}

/**
 * Checked before any LLM call. A hit at cosine ≥ 0.95 (configurable) means the
 * same question was already answered for this ISIN, so the model is skipped.
 */
export async function readQueryCache(
  isin: string,
  embedding: number[],
  minSimilarity = 0.95,
): Promise<CachedAnswer | null> {
  const rows = await query<{
    question: string;
    answer: unknown;
    provider: string | null;
    similarity: number;
  }>(`select question, answer, provider, similarity from match_query_cache($1, $2::halfvec(768), $3)`, [
    isin.toUpperCase(),
    toPgVector(embedding),
    minSimilarity,
  ]);
  const row = rows[0];
  return row
    ? { question: row.question, answer: row.answer, provider: row.provider, similarity: Number(row.similarity) }
    : null;
}

export async function writeQueryCache(args: {
  isin: string;
  question: string;
  questionHash: string;
  embedding: number[];
  answer: unknown;
  provider: string | null;
}): Promise<void> {
  await query(
    `insert into query_cache (isin, question_hash, question, embedding, answer, provider)
     values ($1,$2,$3,$4::halfvec(768),$5::jsonb,$6)
     on conflict (isin, question_hash) do update
       set answer = excluded.answer,
           embedding = excluded.embedding,
           provider = excluded.provider,
           created_at = now(),
           expires_at = now() + interval '14 days'`,
    [
      args.isin.toUpperCase(),
      args.questionHash,
      args.question,
      toPgVector(args.embedding),
      JSON.stringify(args.answer),
      args.provider,
    ],
  );
}

