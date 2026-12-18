import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/env";
import { pool, query, pingDatabase } from "../lib/db";
import { listDocuments, manifest } from "../lib/corpus";
import { fetchCompany } from "../lib/fetcher";
import { generateStockBrief, type StockBrief } from "../lib/agents";
import { readBriefCache, writeBriefCache, type StockIntelPayload } from "../lib/stockIntel";

/**
 * Warm the sample path.
 *
 * For each pre-indexed sample stock this writes:
 *   - `indexed_stocks` with fundamentals + recent announcements, and
 *   - `brief_cache` with the quote-verified Growth/Risk brief.
 *
 * After this runs, `/api/stock-brief` and `/api/portfolio-flags` are primary-key
 * reads: the drawer opens in milliseconds instead of waiting for a PDF parse
 * and three model hops.
 */

const SAMPLE = ["ASIANPAINT", "ATHERENERG", "PINELABS", "TCS", "HDFCBANK"];

async function main() {
  loadEnv();
  const force = process.argv.includes("--force");
  const skipBrief = process.argv.includes("--skip-brief");

  await pingDatabase();
  const schema = fs.readFileSync(path.join(process.cwd(), "supabase", "schema.sql"), "utf8");
  await query(schema);
  console.log("schema applied");

  const docs = await listDocuments();
  const byTicker = new Map(docs.map((d) => [d.ticker.toUpperCase(), d]));

  for (const ticker of SAMPLE) {
    const started = Date.now();
    const doc = byTicker.get(ticker);
    if (!doc) {
      console.log(`${ticker}: SKIP (no chunks; run npm run ingest first)`);
      continue;
    }

    const existing = await readBriefCache(ticker);
    const fresh =
      existing &&
      Date.now() - Date.parse(existing.updatedAt) < 12 * 60 * 60 * 1000 &&
      existing.payload.brief;

    if (fresh && !force) {
      console.log(`${ticker}: brief cache fresh, reusing`);
      continue;
    }

    let fundamentals: unknown = doc.fundamentals ?? null;
    let announcements: unknown = doc.filings ?? [];
    let filings: unknown = [];
    try {
      const fetched = await fetchCompany(ticker);
      if (fetched.fundamentals) fundamentals = fetched.fundamentals;
      if (fetched.announcements.length > 0) announcements = fetched.announcements;
      filings = fetched.filings;
      console.log(`${ticker}: screener ok (${fetched.warnings.length} warning${fetched.warnings.length === 1 ? "" : "s"})`);
    } catch (err) {
      console.log(`${ticker}: screener WARN ${err instanceof Error ? err.message : String(err)}`);
    }

    let brief: StockBrief | null = null;
    let briefError: string | undefined;
    if (!skipBrief) {
      try {
        const generated = await generateStockBrief(ticker);
        if (generated.status === "ok") brief = generated;
        else briefError = generated.status === "unindexed" ? generated.reason : generated.detail;
      } catch (err) {
        briefError = err instanceof Error ? err.message : String(err);
      }
    }

    if (!brief) {
      console.log(`${ticker}: brief UNAVAILABLE ${briefError ?? "skipped"}`);
    }

    await query(
      `insert into indexed_stocks
         (ticker, company, quarter, title, source_url, source_kind, pages, chunk_count,
          fundamentals, filings, status, last_accessed_at, updated_at)
       values ($1,$2,$3,$4,$5,'transcript',$6,$7,$8::jsonb,$9::jsonb,'indexed',now(),now())
       on conflict (ticker) do update set
         company = excluded.company,
         quarter = excluded.quarter,
         title = excluded.title,
         source_url = excluded.source_url,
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
        doc.company,
        doc.quarter,
        doc.title,
        doc.sourceUrl,
        doc.pages,
        doc.chunkCount,
        JSON.stringify(fundamentals),
        JSON.stringify(announcements),
      ],
    );

    const payload: StockIntelPayload = {
      status: brief ? "ok" : "partial",
      ticker,
      company: doc.company,
      quarter: doc.quarter,
      source: {
        title: doc.title,
        url: doc.sourceUrl,
        kind: "transcript",
        parseMethod: "native",
        pages: doc.pages,
        chunks: doc.chunkCount,
      },
      fundamentals: fundamentals as StockIntelPayload["fundamentals"],
      filings: filings as StockIntelPayload["filings"],
      announcements: announcements as StockIntelPayload["announcements"],
      brief: brief ?? null,
      briefError,
      cachedAt: new Date().toISOString(),
      warnings: briefError ? [`Brief unavailable: ${briefError}`] : [],
    };
    await writeBriefCache(payload);
    console.log(
      `${ticker}: cached ${doc.chunkCount} chunks · ${brief ? `${brief.totals.verified} verified bullets` : "no brief"} · ${Date.now() - started} ms`,
    );
  }

  await query(`select trim_filing_corpus(300)`);
  await query(`select cleanup_telemetry(30)`);
  await query(`delete from query_cache where expires_at < now()`);
  console.log("precompute complete");
  await pool().end();
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
