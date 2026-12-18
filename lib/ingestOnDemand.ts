import { pool, query, isDatabaseUnavailable } from "./db";
import { chunkPages } from "./chunk";
import { embedDocuments, toPgVector } from "./embeddings";
import { fetchCompany, downloadFiling } from "./fetcher";
import { parsePdf } from "./pdfParser";
import { generateStockBrief, looksLikeEtf, type StockBrief } from "./agents";
import { indexedStock, type IndexedStockSource } from "./corpus";
import { readBriefCache, writeBriefCache, type StockIntelPayload } from "./stockIntel";
import { runAfterResponse } from "./background";

/**
 * On-demand indexer.
 *
 *   ticker -> static BSE/NSE map -> Screener company page -> latest transcript
 *   (or presentation) -> tiered PDF parse -> ~800-token chunks -> Gemini
 *   embeddings -> filing_chunks -> quote-verified brief -> brief_cache.
 *
 * Cache-first: a ticker indexed in the last 14 days is returned without a
 * network call. A ticker with no filing is cached honestly for 3 days so the
 * UI does not retry a dead end on every load.
 */

const INDEX_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const TRANSIENT_RETRY_MS = 15 * 60 * 1000;
const MAX_PDF_BYTES = 40 * 1024 * 1024;

// At most two auto-scans run at once, in this process. The API route uses the
// same semaphore, so a 10-stock portfolio cannot open 10 PDFs and 10 model runs.
const MAX_CONCURRENT_SCANS = 2;
let activeScans = 0;
const waiters: Array<() => void> = [];

async function acquireSlot(): Promise<() => void> {
  if (activeScans >= MAX_CONCURRENT_SCANS) {
    await new Promise<void>((resolve) => waiters.push(resolve));
  }
  activeScans++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeScans--;
    const next = waiters.shift();
    if (next) next();
  };
}

export interface IngestResult {
  status: "indexed" | "cached" | "no_filing_available" | "unsupported" | "error";
  ticker: string;
  company: string;
  quarter: string | null;
  pages?: number;
  chunks?: number;
  parseMethod?: "native" | "ocr";
  fundamentals: unknown;
  announcements: unknown;
  brief: StockBrief | null;
  warnings: string[];
  error?: string;
  latencyMs: number;
}

function within(iso: string | null | undefined, ttl: number): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && Date.now() - t < ttl;
}

async function touch(ticker: string) {
  // One round-trip for both LRU clocks; best-effort, never fatal.
  await query(
    `with stock as (update indexed_stocks
                        set last_accessed_at = now(), updated_at = updated_at
                      where ticker = $1)
     update filing_chunks set last_accessed_at = now() where ticker = $1`,
    [ticker],
  ).catch(() => undefined);
}

function hasGoodIndex(row: IndexedStockSource | null): row is IndexedStockSource {
  return Boolean(row && row.status === "indexed" && row.chunk_count > 0);
}

function retryFuture(row: IndexedStockSource): boolean {
  if (!row.retry_after) return false;
  const t = Date.parse(row.retry_after);
  return Number.isFinite(t) && t > Date.now();
}

function retryPending(row: IndexedStockSource): boolean {
  if (row.retry_after) return retryFuture(row);
  return within(row.updated_at, NEGATIVE_TTL_MS);
}

/** Record a transient refresh failure without touching the good indexed data. */
async function recordRetryableFailure(ticker: string, detail: string): Promise<void> {
  await query(
    `update indexed_stocks
        set last_error = $2,
            retry_after = now() + ($3::double precision * interval '1 millisecond')
      where ticker = $1`,
    [ticker, detail.slice(0, 500), TRANSIENT_RETRY_MS],
  ).catch(() => undefined);
}

async function preserveGoodIndex(args: {
  ticker: string;
  existing: IndexedStockSource;
  cached: Awaited<ReturnType<typeof readBriefCache>>;
  started: number;
  warning: string;
  detail: string;
}): Promise<IngestResult> {
  await recordRetryableFailure(args.ticker, args.detail);
  return {
    status: "cached",
    ticker: args.ticker,
    company: args.existing.company ?? args.existing.ticker,
    quarter: args.existing.quarter,
    pages: args.existing.pages ?? undefined,
    chunks: args.existing.chunk_count || undefined,
    fundamentals: args.existing.fundamentals,
    announcements: args.existing.filings,
    brief: args.cached?.payload.brief ?? null,
    warnings: [...(args.cached?.payload.warnings ?? []), args.warning],
    latencyMs: Date.now() - args.started,
  };
}

async function markNoFiling(args: {
  ticker: string;
  company: string;
  quarter: string | null;
  fundamentals: unknown;
  announcements: unknown;
  warnings: string[];
  reason: string;
  retryAfterMs: number;
  lastError?: string;
}): Promise<void> {
  await query(
    `insert into indexed_stocks
       (ticker, company, quarter, title, source_url, source_kind, pages, chunk_count,
        fundamentals, filings, status, last_error, retry_after, last_accessed_at, updated_at)
     values ($1,$2,$3,$4,null,null,0,0,$5::jsonb,$6::jsonb,'no_filing_available',$7,
             now() + ($8::double precision * interval '1 millisecond'), now(), now())
     on conflict (ticker) do update set
       company = excluded.company,
       quarter = excluded.quarter,
       title = excluded.title,
       fundamentals = excluded.fundamentals,
       filings = excluded.filings,
       status = 'no_filing_available',
       chunk_count = 0,
       pages = 0,
       last_error = excluded.last_error,
       retry_after = excluded.retry_after,
       last_accessed_at = now(),
       updated_at = now()`,
    [
      args.ticker,
      args.company,
      args.quarter,
      args.reason,
      JSON.stringify(args.fundamentals),
      JSON.stringify(args.announcements),
      args.lastError ?? args.reason,
      args.retryAfterMs,
    ],
  );
}

async function fromCached(
  ticker: string,
  row: IndexedStockSource,
  cached: Awaited<ReturnType<typeof readBriefCache>>,
  status: "cached" | "no_filing_available",
  latencyMs: number,
): Promise<IngestResult> {
  runAfterResponse(() => touch(ticker));
  return {
    status,
    ticker,
    company: row.company ?? row.ticker,
    quarter: row.quarter,
    pages: row.pages ?? undefined,
    chunks: row.chunk_count || undefined,
    fundamentals: row.fundamentals,
    announcements: row.filings,
    brief: cached?.payload.brief ?? null,
    warnings: cached?.payload.warnings ?? [],
    latencyMs,
  };
}

export async function ingestOnDemand(tickerRaw: string, opts?: { force?: boolean }): Promise<IngestResult> {
  const started = Date.now();
  const ticker = tickerRaw.trim().toUpperCase();

  if (!/^[A-Z0-9&-]{1,20}$/.test(ticker)) {
    return {
      status: "unsupported",
      ticker,
      company: ticker,
      quarter: null,
      fundamentals: null,
      announcements: [],
      brief: null,
      warnings: [],
      error: "invalid_ticker",
      latencyMs: Date.now() - started,
    };
  }
  if (looksLikeEtf(ticker)) {
    return {
      status: "unsupported",
      ticker,
      company: ticker,
      quarter: null,
      fundamentals: null,
      announcements: [],
      brief: null,
      warnings: [],
      error: "etf_has_no_earnings_call",
      latencyMs: Date.now() - started,
    };
  }

  let existing: IndexedStockSource | null = null;
  let cached: Awaited<ReturnType<typeof readBriefCache>> = null;
  try {
    existing = await indexedStock(ticker);
    cached = await readBriefCache(ticker);
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return {
        status: "error",
        ticker,
        company: ticker,
        quarter: null,
        fundamentals: null,
        announcements: [],
        brief: null,
        warnings: [],
        error: "database_unavailable",
        latencyMs: Date.now() - started,
      };
    }
    throw err;
  }

  if (!opts?.force && existing) {
    if (
      hasGoodIndex(existing) &&
      cached &&
      (within(existing.updated_at, INDEX_TTL_MS) || retryFuture(existing))
    ) {
      return fromCached(ticker, existing, cached, "cached", Date.now() - started);
    }
    if (existing.status === "no_filing_available" && retryPending(existing)) {
      return fromCached(ticker, existing, cached, "no_filing_available", Date.now() - started);
    }
  }

  const release = await acquireSlot();
  try {
    // Chunks are fresh but the brief cache is missing: generate the brief only,
    // without downloading or embedding the filing again.
    if (
      !opts?.force &&
      hasGoodIndex(existing) &&
      (within(existing.updated_at, INDEX_TTL_MS) || retryFuture(existing))
    ) {
      let brief: StockBrief | null = null;
      let briefError: string | undefined;
      try {
        const generated = await generateStockBrief(ticker);
        if (generated.status === "ok") brief = generated;
        else briefError = generated.status === "unindexed" ? generated.reason : generated.detail;
      } catch (err) {
        briefError = err instanceof Error ? err.message : String(err);
      }
      const payload: StockIntelPayload = {
        status: brief ? "ok" : "partial",
        ticker,
        company: existing.company ?? ticker,
        quarter: existing.quarter ?? "Latest",
        source: {
          title: existing.title ?? `${ticker} earnings call`,
          url: existing.source_url ?? "",
          kind: existing.source_kind === "presentation" ? "presentation" : "transcript",
          parseMethod: "native",
          pages: 0,
          chunks: existing.chunk_count,
        },
        fundamentals: existing.fundamentals as StockIntelPayload["fundamentals"],
        filings: [],
        announcements: (existing.filings as StockIntelPayload["announcements"]) ?? [],
        brief,
        briefError,
        cachedAt: new Date().toISOString(),
        warnings: briefError ? [`Brief unavailable: ${briefError}`] : [],
      };
      await writeBriefCache(payload);
      runAfterResponse(() => touch(ticker));
      return {
        status: "indexed",
        ticker,
        company: payload.company,
        quarter: payload.quarter,
        chunks: existing.chunk_count,
        fundamentals: existing.fundamentals,
        announcements: existing.filings,
        brief,
        warnings: payload.warnings,
        error: brief ? undefined : "brief_unavailable",
        latencyMs: Date.now() - started,
      };
    }

    const fetched = await fetchCompany(ticker);
    const company = fetched.ticker.name || ticker;
    // Resolve once: `filing_chunks.isin` is what lets the risk graph, promise
    // ledger and ISIN-scoped retrieval see an on-demand indexed ticker.
    const isin = fetched.ticker.isin ?? null;
    const warnings = [...fetched.warnings];

    if (!fetched.filing) {
      const reason = "No transcript or investor presentation was found on Screener or BSE.";
      if (hasGoodIndex(existing)) {
        return preserveGoodIndex({
          ticker,
          existing,
          cached,
          started,
          warning: "No current filing was found; serving the last indexed transcript.",
          detail: "no_filing_on_source",
        });
      }
      await markNoFiling({
        ticker,
        company,
        quarter: fetched.fundamentals?.asOf ?? null,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        warnings: [...warnings, reason],
        reason,
        retryAfterMs: NEGATIVE_TTL_MS,
        lastError: reason,
      });
      const payload: StockIntelPayload = {
        status: "partial",
        ticker,
        company,
        quarter: fetched.fundamentals?.asOf ?? "Latest",
        source: {
          title: reason,
          url: fetched.sourceUrl ?? "",
          kind: "transcript",
          parseMethod: "native",
          pages: 0,
          chunks: 0,
        },
        fundamentals: fetched.fundamentals,
        filings: fetched.filings,
        announcements: fetched.announcements,
        brief: null,
        briefError: "no_filing_available",
        cachedAt: new Date().toISOString(),
        warnings: [...warnings, reason],
      };
      await writeBriefCache(payload);
      return {
        status: "no_filing_available",
        ticker,
        company,
        quarter: payload.quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        brief: null,
        warnings: payload.warnings,
        error: "no_filing_available",
        latencyMs: Date.now() - started,
      };
    }

    const filing = fetched.filing;
    const quarter = filing.quarter ?? fetched.fundamentals?.asOf ?? "Latest";
    let downloaded: Awaited<ReturnType<typeof downloadFiling>>;
    try {
      downloaded = await downloadFiling(filing, ticker);
    } catch (err) {
      const detail = `Filing download failed: ${err instanceof Error ? err.message : String(err)}`;
      if (hasGoodIndex(existing)) {
        return preserveGoodIndex({
          ticker,
          existing,
          cached,
          started,
          warning: "The filing could not be re-downloaded; serving the last indexed transcript.",
          detail,
        });
      }
      const reason = "The filing PDF could not be downloaded.";
      await markNoFiling({
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        warnings: [...warnings, reason],
        reason,
        retryAfterMs: TRANSIENT_RETRY_MS,
        lastError: detail,
      });
      return {
        status: "no_filing_available",
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        brief: null,
        warnings: [...warnings, reason],
        error: "pdf_download_failed",
        latencyMs: Date.now() - started,
      };
    }

    if (downloaded.buffer.length > MAX_PDF_BYTES) {
      const reason = "Filing PDF is larger than 40 MB; it was not parsed.";
      if (hasGoodIndex(existing)) {
        return preserveGoodIndex({
          ticker,
          existing,
          cached,
          started,
          warning: "The refreshed filing PDF is too large; serving the last indexed transcript.",
          detail: reason,
        });
      }
      await markNoFiling({
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        warnings: [...warnings, reason],
        reason,
        retryAfterMs: TRANSIENT_RETRY_MS,
        lastError: reason,
      });
      return {
        status: "no_filing_available",
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        brief: null,
        warnings: [...warnings, reason],
        error: "pdf_too_large",
        latencyMs: Date.now() - started,
      };
    }

    const parsed = await parsePdf(downloaded.buffer, ticker, downloaded.checksum);
    if (!parsed || parsed.pages.length === 0) {
      const reason = "The PDF could not be read by the native parser or OCR, so no brief can be verified.";
      if (hasGoodIndex(existing)) {
        return preserveGoodIndex({
          ticker,
          existing,
          cached,
          started,
          warning: "The refreshed PDF could not be read; serving the last indexed transcript.",
          detail: `pdf_unreadable: ${(parsed?.warnings ?? []).join(" | ").slice(0, 300)}`,
        });
      }
      await markNoFiling({
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        warnings: [...warnings, ...(parsed?.warnings ?? []), reason],
        reason,
        retryAfterMs: TRANSIENT_RETRY_MS,
        lastError: `pdf_unreadable: ${(parsed?.warnings ?? []).join(" | ").slice(0, 300)}`,
      });
      return {
        status: "no_filing_available",
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        brief: null,
        warnings: [...warnings, ...(parsed?.warnings ?? []), reason],
        error: "pdf_unreadable",
        latencyMs: Date.now() - started,
      };
    }
    warnings.push(...parsed.warnings);

    const chunks = chunkPages(parsed.pages);
    if (chunks.length === 0) {
      const reason = "The filing parsed but produced no usable text chunks.";
      if (hasGoodIndex(existing)) {
        return preserveGoodIndex({
          ticker,
          existing,
          cached,
          started,
          warning: "The refreshed filing produced no usable text; serving the last indexed transcript.",
          detail: reason,
        });
      }
      await markNoFiling({
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        warnings: [...warnings, reason],
        reason,
        retryAfterMs: TRANSIENT_RETRY_MS,
        lastError: reason,
      });
      return {
        status: "no_filing_available",
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        brief: null,
        warnings: [...warnings, reason],
        error: "no_usable_text",
        latencyMs: Date.now() - started,
      };
    }

    let vectors: number[][];
    try {
      vectors = await embedDocuments(chunks.map((c) => c.content));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      if (hasGoodIndex(existing)) {
        return preserveGoodIndex({
          ticker,
          existing,
          cached,
          started,
          warning: "The filing could not be re-embedded; serving the last indexed transcript.",
          detail: `embedding_failed: ${detail}`,
        });
      }
      return {
        status: "error",
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        brief: null,
        warnings,
        error: `embedding_failed: ${detail}`,
        latencyMs: Date.now() - started,
      };
    }
    if (vectors.length !== chunks.length) {
      if (hasGoodIndex(existing)) {
        return preserveGoodIndex({
          ticker,
          existing,
          cached,
          started,
          warning: "The filing embedding failed; serving the last indexed transcript.",
          detail: "embedding_count_mismatch",
        });
      }
      return {
        status: "error",
        ticker,
        company,
        quarter,
        fundamentals: fetched.fundamentals,
        announcements: fetched.announcements,
        brief: null,
        warnings,
        error: "embedding_count_mismatch",
        latencyMs: Date.now() - started,
      };
    }

    const title = `${company} — ${filing.kind === "transcript" ? "earnings call transcript" : "investor presentation"}${
      filing.monthYear ? ` (${filing.monthYear})` : ""
    }`;

    const pageNumbers = chunks.map((c) => c.page_number);
    const chunkIndexes = chunks.map((c) => c.chunk_index);
    const contents = chunks.map((c) => c.content);
    const vectorStrings = vectors.map((v) => toPgVector(v));
    const headers = chunks.map(
      (c) => `[${company} | ${filing.kind} | ${quarter} | Page ${c.page_number}]\n${c.content}`,
    );
    const docId = `TRANSCRIPT:${ticker}:${quarter}`;

    const client = await pool().connect();
    try {
      await client.query("begin");
      // Only the latest quarter per ticker survives.
      await client.query(`delete from filing_chunks where ticker = $1 and quarter <> $2`, [ticker, quarter]);
      // One set-based upsert instead of a per-chunk round-trip inside the tx.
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
                       isin = coalesce(excluded.isin, filing_chunks.isin),
                       doc_id = coalesce(excluded.doc_id, filing_chunks.doc_id),
                       doc_type = excluded.doc_type, fiscal_period = excluded.fiscal_period,
                       contextual_content = excluded.contextual_content, last_accessed_at = now()`,
        [
          ticker,
          quarter,
          pageNumbers,
          chunkIndexes,
          contents,
          vectorStrings,
          isin,
          docId,
          filing.kind,
          quarter,
          headers,
        ],
      );
      await client.query(
        `delete from filing_chunks where ticker = $1 and quarter = $2 and chunk_index >= $3`,
        [ticker, quarter, chunks.length],
      );
      await client.query(
        `insert into indexed_stocks
           (ticker, company, quarter, title, source_url, source_kind, pages, chunk_count,
            fundamentals, filings, status, last_error, retry_after, last_accessed_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,'indexed',null,null,now(),now())
         on conflict (ticker) do update set
           company = excluded.company,
           quarter = excluded.quarter,
           title = excluded.title,
           source_url = excluded.source_url,
           source_kind = excluded.source_kind,
           pages = excluded.pages,
           chunk_count = excluded.chunk_count,
           fundamentals = excluded.fundamentals,
           filings = excluded.filings,
           status = 'indexed',
           last_error = null,
           retry_after = null,
           last_accessed_at = now(),
           updated_at = now()`,
        [
          ticker,
          company,
          quarter,
          title,
          filing.url,
          filing.kind,
          parsed.totalPages,
          chunks.length,
          JSON.stringify(fetched.fundamentals),
          JSON.stringify(fetched.announcements),
        ],
      );
      await client.query("commit");
    } catch (err) {
      await client.query("rollback");
      throw err;
    } finally {
      client.release();
    }

    // Bound the corpus at 300 stocks (~165 MB at the measured 147 chunks per
    // filing). Never fatal: if the trim fails, the index still works.
    await query(`select trim_filing_corpus(300)`).catch(() => undefined);

    let brief: StockBrief | null = null;
    let briefError: string | undefined;
    try {
      const generated = await generateStockBrief(ticker);
      if (generated.status === "ok") brief = generated;
      else if (generated.status === "unindexed") briefError = generated.reason;
      else briefError = generated.detail;
    } catch (err) {
      briefError = err instanceof Error ? err.message : String(err);
    }

    const payload: StockIntelPayload = {
      status: brief ? "ok" : "partial",
      ticker,
      company,
      quarter,
      source: {
        title,
        url: filing.url,
        kind: filing.kind,
        parseMethod: parsed.method,
        pages: parsed.totalPages,
        chunks: chunks.length,
      },
      fundamentals: fetched.fundamentals,
      filings: fetched.filings,
      announcements: fetched.announcements,
      brief,
      briefError,
      cachedAt: new Date().toISOString(),
      warnings,
    };
    await writeBriefCache(payload);

    return {
      status: "indexed",
      ticker,
      company,
      quarter,
      pages: parsed.totalPages,
      chunks: chunks.length,
      parseMethod: parsed.method,
      fundamentals: fetched.fundamentals,
      announcements: fetched.announcements,
      brief,
      warnings: briefError ? [...warnings, `Brief unavailable: ${briefError}`] : warnings,
      error: brief ? undefined : "brief_unavailable",
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (hasGoodIndex(existing)) {
      return preserveGoodIndex({
        ticker,
        existing,
        cached,
        started,
        warning: "The refresh failed; serving the last indexed transcript.",
        detail,
      });
    }
    return {
      status: "error",
      ticker,
      company: ticker,
      quarter: null,
      fundamentals: null,
      announcements: [],
      brief: null,
      warnings: [],
      error: detail,
      latencyMs: Date.now() - started,
    };
  } finally {
    release();
  }
}
