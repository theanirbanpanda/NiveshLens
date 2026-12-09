import { toPgVector, embedQuery } from "./embeddings";
import { query } from "./db";
import { manifestEntry } from "./corpus";

export interface RetrievedChunk {
  chunkId: number;
  ticker: string;
  quarter: string;
  pageNumber: number;
  chunkIndex: number;
  content: string;
  score: number;
  title: string;
  sourceUrl: string;
}

interface Row {
  id: number;
  ticker: string;
  quarter: string;
  page_number: number;
  chunk_index: number;
  content: string;
  similarity: number;
}

/**
 * Cosine-similarity search through the match_filing_chunks RPC, restricted to
 * one ticker. A "grounded" answer about Asian Paints must never be assembled
 * from Ather Energy's transcript.
 */
export async function retrieve(ticker: string, question: string, k = 8): Promise<RetrievedChunk[]> {
  const vector = await embedQuery(question);
  const rows = await query<Row>(
    `select * from match_filing_chunks($1::vector, $2, $3)`,
    [toPgVector(vector), ticker, k],
  );
  const entry = manifestEntry(ticker);

  return rows.map((r) => ({
    chunkId: Number(r.id),
    ticker: r.ticker,
    quarter: r.quarter,
    pageNumber: Number(r.page_number),
    chunkIndex: Number(r.chunk_index),
    content: r.content,
    score: Number(r.similarity),
    title: entry?.title ?? `${ticker} earnings call`,
    sourceUrl: entry?.sourceUrl ?? "",
  }));
}
