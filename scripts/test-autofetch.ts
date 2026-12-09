import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/env";
import { pool, query, pingDatabase } from "../lib/db";
import { ingestOnDemand, type IngestResult } from "../lib/ingestOnDemand";

/**
 * Required proof: five real, non-pre-indexed stocks go through the automated
 * Screener -> transcript -> PDF -> chunks -> embeddings -> brief pipeline.
 * No PDF is ever supplied by hand, and a failure is printed as a failure.
 */

const DEFAULT_TICKERS = ["INFY", "ITC", "RELIANCE", "TRENT", "KPITTECH"];
const argTickers = process.argv
  .slice(2)
  .filter((a) => !a.startsWith("-"))
  .map((a) => a.trim().toUpperCase())
  .filter((a) => /^[A-Z0-9&-]{1,20}$/.test(a));
const TICKERS = argTickers.length > 0 ? argTickers : DEFAULT_TICKERS;
// `--no-force` reuses fresh index entries: a fast, quota-safe proof run.
const FORCE = !process.argv.includes("--no-force");

function line(r: IngestResult): string {
  const f = r.fundamentals as
    | { pe?: number | null; roe?: number | null; debtToEquity?: number | null; asOf?: string }
    | null;
  const bullets = r.brief ? r.brief.totals.verified : 0;
  return [
    r.ticker.padEnd(10),
    r.status.padEnd(20),
    `${String(r.pages ?? "—").padStart(3)}p`,
    `${String(r.chunks ?? "—").padStart(3)}c`,
    (r.parseMethod ?? "—").padEnd(6),
    `P/E ${f?.pe ?? "—"}`,
    `ROE ${f?.roe ?? "—"}`,
    `D/E ${f?.debtToEquity ?? "—"}`,
    `brief ${bullets}`,
    `${r.latencyMs} ms`,
  ].join(" · ");
}

async function main() {
  loadEnv();
  await pingDatabase();
  const schema = fs.readFileSync(path.join(process.cwd(), "supabase", "schema.sql"), "utf8");
  await query(schema);

  console.log(`auto-fetch proof · ${TICKERS.length} real non-indexed stocks`);
  console.log(`chain: ${process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"} → ${process.env.GROQ_MODEL || "openai/gpt-oss-120b"} → ${process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free"}\n`);

  const results: IngestResult[] = [];
  const queue = [...TICKERS];
  const worker = async () => {
    for (;;) {
      const ticker = queue.shift();
      if (!ticker) return;
      process.stdout.write(`[scan] ${ticker} ... `);
      try {
        const result = await ingestOnDemand(ticker, { force: FORCE });
        results.push(result);
        console.log(`${result.status} · ${result.pages ?? "—"} pages · ${result.chunks ?? "—"} chunks · ${result.latencyMs} ms`);
        if (result.error) console.log(`        error: ${result.error}`);
        for (const w of result.warnings) console.log(`        warn: ${w}`);
      } catch (err) {
        const failed: IngestResult = {
          status: "error",
          ticker,
          company: ticker,
          quarter: null,
          fundamentals: null,
          announcements: [],
          brief: null,
          warnings: [],
          error: err instanceof Error ? err.message : String(err),
          latencyMs: 0,
        };
        results.push(failed);
        console.log(`FAILED: ${failed.error}`);
      }
    }
  };
  await Promise.all([worker(), worker()]);

  console.log("\nresults");
  console.log(
    "ticker     · status               · pages · chunks · parse  · metrics · brief · latency",
  );
  for (const ticker of TICKERS) {
    const r = results.find((x) => x.ticker === ticker);
    console.log(r ? line(r) : `${ticker.padEnd(10)} · MISSING`);
  }

  const db = await query<{ ticker: string; quarter: string; chunks: number; pages: number }>(
    `select ticker, quarter, count(*)::int as chunks, max(page_number)::int as pages
       from filing_chunks where ticker = any($1::text[])
      group by ticker, quarter order by ticker`,
    [TICKERS],
  );
  console.log("\ndatabase verification (latest quarter per ticker)");
  for (const row of db) {
    console.log(`${row.ticker.padEnd(10)} ${row.quarter.padEnd(10)} ${row.chunks} chunks across ${row.pages} pages`);
  }

  const succeeded = results.filter((r) => r.status === "indexed" || r.status === "cached").length;
  const withBrief = results.filter((r) => r.brief).length;
  console.log(`\nsummary: ${succeeded}/${TICKERS.length} indexed · ${withBrief}/${TICKERS.length} with verified briefs`);

  if (succeeded < TICKERS.length) process.exitCode = 1;
  await pool().end();
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
