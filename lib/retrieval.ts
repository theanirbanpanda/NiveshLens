import { toPgVector, embedQuery } from "./embeddings";
import { query } from "./db";
import { manifestEntry } from "./corpus";
import { instrumentBySymbol } from "./instrumentResolver";
import { runAfterResponse } from "./background";

export interface RetrievedChunk {
  chunkId: number;
  ticker: string;
  isin: string;
  quarter: string;
  docType: string;
  docId: string;
  pageNumber: number;
  chunkIndex: number;
  content: string;
  contextualContent: string;
  score: number;
  title: string;
  sourceUrl: string;
}

interface Row {
  id: number;
  ticker: string;
  quarter: string;
  isin: string | null;
  doc_type: string | null;
  doc_id: string | null;
  page_number: number;
  chunk_index: number;
  content: string;
  contextual_content: string | null;
  score: number;
}

interface SourceRow {
  title: string | null;
  source_url: string | null;
}

async function sourceFor(ticker: string): Promise<{ title: string; sourceUrl: string }> {
  try {
    const rows = await query<SourceRow>(
      `select title, source_url from indexed_stocks where ticker = $1`,
      [ticker.toUpperCase()],
    );
    if (rows[0]?.title) {
      return { title: rows[0].title, sourceUrl: rows[0].source_url ?? "" };
    }
  } catch {
    // A metadata miss must not break retrieval; the manifest fallback is safe.
  }
  const entry = manifestEntry(ticker);
  return {
    title: entry?.title ?? `${ticker} earnings call`,
    sourceUrl: entry?.sourceUrl ?? "",
  };
}

/** Canonical ISIN for a ticker, or null when the master has no row. */
export async function resolveIsin(ticker: string): Promise<string | null> {
  const upper = ticker.toUpperCase();
  const inst = await instrumentBySymbol(upper);
  if (inst) return inst.isin;
  const rows = await query<{ isin: string }>(
    `select isin from filing_chunks where ticker = $1 and isin is not null limit 1`,
    [upper],
  );
  return rows[0]?.isin ?? null;
}

/**
 * Hybrid (vector + full-text) RRF search through `hybrid_search_chunks`,
 * restricted to one ISIN. The ISIN filter is applied inside both candidate
 * CTEs, so an answer about Asian Paints can never be assembled from Ather
 * Energy's transcript even if the two texts are semantically close.
 */
export async function retrieve(
  ticker: string,
  question: string,
  k = 8,
  precomputed?: number[],
): Promise<RetrievedChunk[]> {
  const upper = ticker.toUpperCase();
  const isinPromise = resolveIsin(upper);
  const vectorPromise = precomputed ? Promise.resolve(precomputed) : embedQuery(question);
  // If the ticker has no canonical ISIN we return before awaiting the vector;
  // mark the speculative embedding rejection as handled so an unindexed ticker
  // cannot produce an unhandled rejection.
  vectorPromise.catch(() => undefined);

  const isin = await isinPromise;
  if (!isin) return []; // honest empty: no canonical instrument, no evidence

  const vector = await vectorPromise;
  const [rows, source] = await Promise.all([
    query<Row>(
      `select * from hybrid_search_chunks($1, $2::halfvec(768), $3::text[], $4)`,
      [question, toPgVector(vector), [isin], k],
    ),
    sourceFor(upper),
  ]);

  // LRU clock: reading a filing makes it recent. Best-effort, never fatal.
  runAfterResponse(() =>
    query(
      `with chunks as (update filing_chunks set last_accessed_at = now() where isin = $1)
       update indexed_stocks set last_accessed_at = now() where ticker = $2`,
      [isin, upper],
    ),
  );

  return rows.map((r) => ({
    chunkId: Number(r.id),
    ticker: r.ticker,
    isin: r.isin ?? isin,
    quarter: r.quarter,
    docType: r.doc_type ?? "transcript",
    docId: r.doc_id ?? `${r.ticker}:${r.quarter}`,
    pageNumber: Number(r.page_number),
    chunkIndex: Number(r.chunk_index),
    content: r.content,
    contextualContent: r.contextual_content ?? r.content,
    score: Number(r.score),
    title: source.title,
    sourceUrl: source.sourceUrl,
  }));
}
