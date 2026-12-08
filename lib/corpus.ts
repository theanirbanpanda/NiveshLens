import { query } from "./db";

export interface DocumentMeta {
  id: number;
  ticker: string;
  company: string;
  title: string;
  quarter: string;
  sourceUrl: string;
  pages: number;
  chunkCount: number;
  credits: number;
}

interface Row {
  id: number;
  ticker: string;
  company: string;
  title: string;
  quarter: string;
  source_url: string;
  pages: number;
  chunk_count: number;
  credits: number;
}

export async function listDocuments(): Promise<DocumentMeta[]> {
  const rows = await query<Row>(
    `select d.id, d.ticker, d.company, d.title, d.quarter, d.source_url, d.pages, d.credits,
            count(c.id)::int as chunk_count
       from documents d
       left join chunks c on c.document_id = d.id
      group by d.id
      order by d.ticker`,
  );
  return rows.map((r) => ({
    id: Number(r.id),
    ticker: r.ticker,
    company: r.company,
    title: r.title,
    quarter: r.quarter,
    sourceUrl: r.source_url,
    pages: Number(r.pages),
    chunkCount: Number(r.chunk_count),
    credits: Number(r.credits),
  }));
}

export async function getDocument(ticker: string): Promise<DocumentMeta | null> {
  const docs = await listDocuments();
  return docs.find((d) => d.ticker.toUpperCase() === ticker.toUpperCase()) ?? null;
}

export async function indexedTickers(): Promise<Set<string>> {
  const docs = await listDocuments();
  return new Set(docs.map((d) => d.ticker.toUpperCase()));
}
