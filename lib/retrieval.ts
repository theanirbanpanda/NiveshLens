import { query } from "./db";
import { embedQuery, toPgVector } from "./embeddings";

export interface RetrievedChunk {
  chunkId: number;
  ticker: string;
  page: number;
  chunkIndex: number;
  content: string;
  score: number;
  title: string;
  quarter: string;
  sourceUrl: string;
}

interface Row {
  chunk_id: number;
  ticker: string;
  page_number: number;
  chunk_index: number;
  content: string;
  score: number;
  title: string;
  quarter: string;
  source_url: string;
}

/**
 * Cosine similarity search restricted to one ticker. Restricting to the ticker
 * first is deliberate: a "grounded" answer about Asian Paints must never be
 * assembled from Ather Energy's transcript.
 */
export async function retrieve(ticker: string, question: string, k = 8): Promise<RetrievedChunk[]> {
  const vector = await embedQuery(question);
  const rows = await query<Row>(
    `select c.id as chunk_id, c.ticker, c.page_number, c.chunk_index, c.content,
            1 - (c.embedding <=> $1::vector) as score,
            d.title, d.quarter, d.source_url
       from chunks c
       join documents d on d.id = c.document_id
      where c.ticker = $2
      order by c.embedding <=> $1::vector
      limit $3`,
    [toPgVector(vector), ticker, k],
  );
  return rows.map((r) => ({
    chunkId: Number(r.chunk_id),
    ticker: r.ticker,
    page: Number(r.page_number),
    chunkIndex: Number(r.chunk_index),
    content: r.content,
    score: Number(r.score),
    title: r.title,
    quarter: r.quarter,
    sourceUrl: r.source_url,
  }));
}
