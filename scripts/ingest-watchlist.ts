import { loadEnv } from "../lib/env";
import { pool, query } from "../lib/db";
import { ingestOnDemand } from "../lib/ingestOnDemand";
import { resolveTicker } from "../lib/tickerMap";

/**
 * Index a list of tickers through the on-demand pipeline.
 *
 *   npx tsx scripts/ingest-watchlist.ts --symbols=ESDS,AUGMONT,DEEPA
 *   npx tsx scripts/ingest-watchlist.ts --symbols=... --force
 *
 * Every symbol is attempted against the live Screener/BSE discovery path; no
 * result is fabricated. A symbol with no filing is recorded as
 * `no_filing_available`, an unknown symbol as `unsupported`, and a provider
 * failure prints its real reason. The script exits non-zero only when *no*
 * symbol could be indexed, so partial coverage is visible in the coverage line
 * instead of hiding behind a green build.
 */

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  if (hit) return hit.slice(prefix.length);
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

interface Row {
  symbol: string;
  status: string;
  quarter: string | null;
  chunks: number | null;
  detail: string;
}

async function main() {
  loadEnv();
  const raw = arg("symbols");
  if (!raw) {
    console.error("usage: npx tsx scripts/ingest-watchlist.ts --symbols=SYM1,SYM2,...");
    process.exit(2);
  }
  const symbols = raw
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const force = process.argv.includes("--force");

  console.log(`ingest-watchlist: ${symbols.length} symbol(s) requested${force ? " (force)" : ""}`);
  console.log("");

  const rows: Row[] = [];
  for (const symbol of symbols) {
    const resolved = resolveTicker(symbol);
    const started = Date.now();
    try {
      const result = await ingestOnDemand(symbol, { force });
      const detail =
        result.status === "indexed" || result.status === "cached"
          ? `${result.chunks ?? 0} chunks · ${Date.now() - started}ms`
          : result.status === "no_filing_available"
            ? `no transcript/presentation found${result.warnings.length ? ` (${result.warnings[0]})` : ""}`
            : result.status === "unsupported"
              ? `unsupported: ${result.error ?? "unknown"}`
              : `error: ${result.error ?? "unknown"}`;
      rows.push({
        symbol,
        status: result.status,
        quarter: result.quarter,
        chunks: result.chunks ?? null,
        detail,
      });
    } catch (err) {
      rows.push({
        symbol,
        status: "error",
        quarter: null,
        chunks: null,
        detail: err instanceof Error ? err.message.slice(0, 160) : String(err),
      });
    }
    const row = rows[rows.length - 1];
    const mark =
      row.status === "indexed" || row.status === "cached" ? "✓" : row.status === "error" ? "✗" : "·";
    console.log(
      `${mark} ${symbol.padEnd(12)} ${(row.quarter ?? "-").padEnd(9)} ${row.status.padEnd(20)} ${row.detail}` +
        (resolved.known ? "" : "  [not in exchange master]"),
    );
  }

  // Confirm against the database, not just the in-memory result.
  const tickers = rows.map((r) => r.symbol);
  const dbRows = await query<{ ticker: string; chunk_count: number | null; status: string }>(
    `select ticker, chunk_count, status from indexed_stocks where ticker = any($1::text[])`,
    [tickers],
  );
  const dbMap = new Map(dbRows.map((r) => [r.ticker, r]));
  const covered = tickers.filter((t) => {
    const row = dbMap.get(t);
    return row?.status === "indexed" && (row.chunk_count ?? 0) > 0;
  });
  const missing = tickers.filter((t) => !covered.includes(t));

  console.log("");
  console.log(`watchlist coverage: ${covered.length}/${tickers.length}`);
  if (missing.length) console.log(`not indexed: ${missing.join(", ")}`);
  await pool().end().catch(() => undefined);

  if (covered.length === 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
