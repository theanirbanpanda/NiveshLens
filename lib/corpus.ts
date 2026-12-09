import manifestJson from "../scripts/corpus-manifest.json";
import { query } from "./db";

/**
 * Corpus metadata lives in the manifest; chunk/page counts come from Postgres.
 * The database stores only the filing text and its embedding, so the exact
 * source document for every citation is resolved here.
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
}

const MANIFEST = manifestJson as ManifestEntry[];

interface CountRow {
  ticker: string;
  quarter: string;
  pages: number;
  chunks: number;
}

async function counts(): Promise<Map<string, { pages: number; chunks: number }>> {
  const rows = await query<CountRow>(
    `select ticker, quarter, max(page_number)::int as pages, count(*)::int as chunks
       from filing_chunks
      group by ticker, quarter`,
  );
  const map = new Map<string, { pages: number; chunks: number }>();
  for (const r of rows) {
    map.set(`${r.ticker}|${r.quarter}`, { pages: Number(r.pages), chunks: Number(r.chunks) });
  }
  return map;
}

export async function listDocuments(): Promise<DocumentMeta[]> {
  const byKey = await counts();
  return MANIFEST.flatMap((entry) => {
    const c = byKey.get(`${entry.ticker}|${entry.quarter}`);
    if (!c || c.chunks === 0) return [];
    return [{ ...entry, pages: c.pages, chunkCount: c.chunks }];
  });
}

export async function getDocument(ticker: string): Promise<DocumentMeta | null> {
  const docs = await listDocuments();
  return docs.find((d) => d.ticker.toUpperCase() === ticker.toUpperCase()) ?? null;
}

export async function indexedTickers(): Promise<Set<string>> {
  const rows = await query<{ ticker: string }>(`select distinct ticker from filing_chunks`);
  return new Set(rows.map((r) => r.ticker.toUpperCase()));
}

export function manifestEntry(ticker: string): ManifestEntry | null {
  return MANIFEST.find((m) => m.ticker.toUpperCase() === ticker.toUpperCase()) ?? null;
}

export function manifest(): ManifestEntry[] {
  return MANIFEST;
}
