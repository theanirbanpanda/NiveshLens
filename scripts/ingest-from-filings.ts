import { loadEnv, requireEnv } from "../lib/env";
import { pool, query } from "../lib/db";
import { chunkPages, type ParsedPage } from "../lib/chunk";
import { embedDocuments, toPgVector, EMBEDDING_DIM, embedQuery } from "../lib/embeddings";

/**
 * Index freshly-synced Reg-30/32 filings into the retrieval corpus.
 *
 *   npx tsx scripts/ingest-from-filings.ts [--limit 10] [--ticker TCS]
 *
 * The Python ETL (`etl/sync_filings.py`) writes parsed filings, including the
 * per-page text from a native PDF parse. This script turns those pages into
 * page-preserving ~800-token chunks, adds a deterministic contextual header,
 * embeds with gemini-embedding-001 (768-d, L2-normalised by the model), and
 * upserts into `filing_chunks`.
 *
 * Rules that are not negotiable:
 *   - a chunk never spans a page, so every citation page is the real page;
 *   - a PDF without page boundaries is skipped, never indexed as "page 1";
 *   - a filing whose `sha256` is already in `documents` is not embedded again;
 *   - a quarter that already has chunk rows is not overwritten by a different
 *     document, so a press release cannot clobber the earnings transcript.
 */

interface FilingRow {
  news_id: string;
  isin: string;
  category: string | null;
  subject: string | null;
  filing_at: string | null;
  pdf_url: string | null;
  sha256: string;
  page_count: number | null;
  parse_tier: string;
  pages: string[] | null;
  ticker: string | null;
  company: string | null;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Quarter in which the filing was made (Indian fiscal year, Apr–Mar). */
export function filingQuarter(iso: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return "Latest";
  const m = d.getUTCMonth() + 1;
  const y = d.getUTCFullYear();
  const q = m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4;
  const fy = m >= 4 ? y + 1 : y;
  return `Q${q} FY${String(fy).slice(-2)}`;
}

function docTypeFor(row: FilingRow): string {
  const hay = `${row.category ?? ""} ${row.subject ?? ""}`.toLowerCase();
  if (/transcript|earnings call|concall|analyst call/.test(hay)) return "transcript";
  if (/investor presentation|presentation/.test(hay)) return "presentation";
  if (/monitoring agency/.test(hay)) return "monitoring_agency";
  if (/regulation 32/.test(hay)) return "reg32";
  if (/financial result/.test(hay)) return "financial_result";
  if (/press release/.test(hay)) return "press_release";
  return "filing";
}

async function main() {
  loadEnv();
  const limit = Number(arg("limit") ?? 25);
  const onlyTicker = arg("ticker")?.toUpperCase();

  // Fail early if the embedding model or its dimension changed.
  const probe = await embedQuery("NiveshLens filing ingestion dimension probe");
  if (probe.length !== EMBEDDING_DIM) {
    throw new Error(`Embedding dimension mismatch: got ${probe.length}, expected ${EMBEDDING_DIM}`);
  }
  requireEnv("GEMINI_API_KEY");

  const rows = await query<FilingRow>(
    `select f.news_id, f.isin, f.category, f.subject, f.filing_at, f.pdf_url, f.sha256,
            f.page_count, f.parse_tier, f.pages,
            i.nse_symbol as ticker, i.company_name as company
       from filings f
       left join instruments i on i.isin = f.isin
      where f.parse_tier <> 'unparsed'
        and f.sha256 is not null
        and f.pages is not null
        and not exists (select 1 from documents d where d.sha256 = f.sha256)
      order by f.filing_at desc nulls last
      limit $1`,
    [Math.max(1, Math.min(limit, 200))],
  );

  console.log(`ingest-from-filings: ${rows.length} candidate filing(s)`);
  const summary: Array<{ ticker: string; quarter: string; chunks: number; status: string }> = [];

  for (const row of rows) {
    const ticker = (row.ticker ?? "").toUpperCase();
    if (!ticker) {
      summary.push({ ticker: row.isin, quarter: "-", chunks: 0, status: "skipped:no_nse_symbol" });
      continue;
    }
    if (onlyTicker && ticker !== onlyTicker) continue;

    const quarter = filingQuarter(row.filing_at);
    const docType = docTypeFor(row);
    const company = row.company ?? ticker;
    const pages = (row.pages ?? []).filter((p) => typeof p === "string" && p.trim().length > 0);

    if (pages.length === 0) {
      summary.push({ ticker, quarter, chunks: 0, status: "skipped:no_pages" });
      continue;
    }

    // Never mix two documents in one (ticker, quarter) namespace: the natural
    // key would interleave their page numbers.
    let existing: Array<{ chunk_id: number | null; doc_id: string | null }>;
    try {
      existing = await query<{ chunk_id: number | null; doc_id: string | null }>(
        `select min(id)::bigint as chunk_id, min(doc_id) as doc_id
           from filing_chunks where ticker = $1 and quarter = $2`,
        [ticker, quarter],
      );
    } catch (err) {
      summary.push({
        ticker,
        quarter,
        chunks: 0,
        status: `error:db:${err instanceof Error ? err.message.slice(0, 80) : String(err)}`,
      });
      continue;
    }
    if (existing[0]?.chunk_id !== null && existing[0]?.chunk_id !== undefined) {
      if (existing[0].doc_id !== `FILING:${row.news_id}`) {
        summary.push({ ticker, quarter, chunks: 0, status: "skipped:quarter_occupied" });
        continue;
      }
    }

    const parsed: ParsedPage[] = pages.map((markdown, i) => ({ page_number: i + 1, markdown }));
    const chunks = chunkPages(parsed);
    if (chunks.length === 0) {
      summary.push({ ticker, quarter, chunks: 0, status: "skipped:no_text" });
      continue;
    }

    const contextual = chunks.map(
      (c) => `[${company} | ${docType} | ${quarter} | Page ${c.page_number}]\n${c.content}`,
    );
    let vectors: number[][];
    try {
      vectors = await embedDocuments(contextual);
    } catch (err) {
      summary.push({
        ticker,
        quarter,
        chunks: 0,
        status: `error:embedding:${err instanceof Error ? err.message.slice(0, 80) : String(err)}`,
      });
      continue;
    }
    if (vectors.length !== chunks.length) {
      summary.push({ ticker, quarter, chunks: 0, status: "error:embedding_count_mismatch" });
      continue;
    }

    const docId = `FILING:${row.news_id}`;
    const title = `${company} — ${docType.replaceAll("_", " ")}${row.subject ? ` (${row.subject.slice(0, 120)})` : ""}`;
    const pageNumbers = chunks.map((c) => c.page_number);
    const chunkIndexes = chunks.map((c) => c.chunk_index);
    const contents = chunks.map((c) => c.content);
    const vectorStrings = vectors.map((v) => toPgVector(v));
    const client = await pool().connect();
    try {
      await client.query("begin");
      await client.query(
        `insert into filing_chunks
           (ticker, quarter, page_number, chunk_index, content, embedding, isin, doc_id,
            doc_type, fiscal_period, contextual_content, last_accessed_at)
         select $1::text, $2::text, t.page_number, t.chunk_index, t.content,
                t.embedding::halfvec(768), $7::text, $8::text, $9::text, $10::text,
                t.contextual_content, now()
           from unnest($3::int[], $4::int[], $5::text[], $6::text[], $11::text[])
             as t(page_number, chunk_index, content, embedding, contextual_content)
         on conflict (ticker, quarter, page_number, chunk_index)
         do update set content = excluded.content, embedding = excluded.embedding,
                       isin = excluded.isin, doc_id = excluded.doc_id,
                       doc_type = excluded.doc_type, fiscal_period = excluded.fiscal_period,
                       contextual_content = excluded.contextual_content,
                       last_accessed_at = now()`,
        [
          ticker,
          quarter,
          pageNumbers,
          chunkIndexes,
          contents,
          vectorStrings,
          row.isin,
          docId,
          docType,
          quarter,
          contextual,
        ],
      );
      await client.query(
        `insert into documents
           (sha256, news_id, isin, ticker, doc_type, fiscal_period, page_count, chunk_count,
            source_url, source_title)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         on conflict (sha256) do update set
           chunk_count = excluded.chunk_count,
           indexed_at = now()`,
        [
          row.sha256,
          row.news_id,
          row.isin,
          ticker,
          docType,
          quarter,
          pages.length,
          chunks.length,
          row.pdf_url,
          title,
        ],
      );
      // Only create metadata if the ticker is not already indexed; an existing
      // earnings transcript stays the canonical document for that ticker.
      await client.query(
        `insert into indexed_stocks
           (ticker, company, quarter, title, source_url, source_kind, pages, chunk_count,
            status, last_accessed_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,'indexed',now(),now())
         on conflict (ticker) do nothing`,
        [ticker, company, quarter, title, row.pdf_url, docType, pages.length, chunks.length],
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      summary.push({
        ticker,
        quarter,
        chunks: 0,
        status: `error:db:${err instanceof Error ? err.message.slice(0, 80) : String(err)}`,
      });
      continue;
    } finally {
      client.release();
    }

    summary.push({ ticker, quarter, chunks: chunks.length, status: `indexed:${docType}` });
  }

  await query(`select trim_filing_corpus(300)`).catch(() => undefined);

  for (const s of summary) {
    console.log(`  ${s.ticker.padEnd(12)} ${s.quarter.padEnd(8)} ${String(s.chunks).padStart(4)} chunks  ${s.status}`);
  }
  const indexed = summary.filter((s) => s.status.startsWith("indexed")).length;
  const skipped = summary.filter((s) => s.status.startsWith("skipped")).length;
  const failed = summary.filter((s) => s.status.startsWith("error")).length;
  console.log(`ingest-from-filings: ${indexed} indexed · ${skipped} skipped · ${failed} failed`);
  await pool().end();
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
