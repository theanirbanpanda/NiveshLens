import fs from "node:fs";
import { loadEnv } from "../lib/env";
import { parseZerodhaFile } from "../lib/parser";
import { computeRisk, reconcile } from "../lib/riskEngine";
import { embedQuery, EMBEDDING_DIM } from "../lib/embeddings";
import { query, pool } from "../lib/db";
import { toPgVector } from "../lib/embeddings";

/**
 * Phase 1 verification gate.
 *
 *   npx tsx scripts/test-phase1.ts
 *
 * 1. Parses $LOCAL_HOLDINGS_FILE (or the synthetic sample) and asserts zero NaNs.
 * 2. Prints the deterministic risk summary.
 * 3. Live-verifies the embedding dimension.
 * 4. Runs a real match_filing_chunks query and checks page numbers are clean.
 */

const FILE = process.env.LOCAL_HOLDINGS_FILE || "./public/sample-zerodha.xlsx";

function fail(message: string): never {
  throw new Error(message);
}

async function main() {
  loadEnv();
  if (!fs.existsSync(FILE)) fail(`Missing ${FILE}. Set LOCAL_HOLDINGS_FILE to a Zerodha export, or keep the bundled Kite sample at ./public/sample-zerodha.xlsx.`);

  const portfolio = parseZerodhaFile(fs.readFileSync(FILE));
  const { holdings, meta } = portfolio;
  console.log(`file: ${FILE}`);
  console.log(`sheet: ${meta.sheetName} · holdings: ${holdings.length} · warnings: ${meta.warnings.length}`);

  if (holdings.length === 0) fail("No holdings parsed; the sheet layout may have changed.");
  for (const [i, h] of holdings.entries()) {
    for (const [field, value] of Object.entries(h)) {
      if (typeof value === "number" && !Number.isFinite(value)) {
        fail(`NaN/Infinity in holding ${i + 1} (${h.symbol}) field ${field}`);
      }
    }
    if (h.investedValue < 0 || h.currentValue < 0) fail(`Negative value on ${h.symbol}`);
  }
  console.log(`numeric check: all ${holdings.length} holdings finite, zero NaNs`);

  const risk = reconcile(computeRisk(holdings), meta.brokerSummary);
  const r = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

  console.log("\nrisk summary");
  console.log(`  invested        ${r(risk.totals.invested)}`);
  console.log(`  current value   ${r(risk.totals.currentValue)}`);
  console.log(`  overall P&L     ${r(risk.totals.pnl)} (${risk.totals.pnlPct.toFixed(4)}%)`);
  console.log(`  reconciliation  ${risk.reconciliation.ok ? "matches file summary" : "CHECK"}`);
  console.log(`  top 2 stocks    ${risk.concentration.top2StockConcentrationPct.toFixed(2)}%`);
  console.log("  sector concentration (descending)");
  for (const s of risk.sectors) console.log(`    ${s.sector.padEnd(30)} ${s.weightPct.toFixed(2)}%`);
  console.log("  15% drawdown stress (top 2 sectors)");
  for (const s of risk.stress15Pct.topSectors) console.log(`    ${s.sentence}`);

  const probe = await embedQuery("embedding dimension verification");
  if (probe.length !== EMBEDDING_DIM) fail(`Embedding dimension ${probe.length} != ${EMBEDDING_DIM}`);
  console.log(`\nembedding check: gemini-embedding-001 returned ${probe.length} dimensions`);

  const rows = await query<{ ticker: string; page_number: number; content: string; similarity: number }>(
    `select ticker, page_number, content, similarity from match_filing_chunks($1::vector, $2, $3)`,
    [toPgVector(await embedQuery("gross margin")), "ASIANPAINT", 3],
  );
  if (rows.length === 0) fail("Vector query returned zero chunks");
  for (const row of rows) {
    if (!Number.isInteger(Number(row.page_number)) || Number(row.page_number) < 1) {
      fail(`Invalid page number in vector result: ${row.page_number}`);
    }
    if (!row.content || row.content.trim().length < 50) fail("Empty/short chunk returned");
  }
  console.log("\nvector query: ASIANPAINT · 'gross margin'");
  for (const row of rows) {
    console.log(
      `  page ${String(row.page_number).padStart(2)} · similarity ${Number(row.similarity).toFixed(3)} · ${row.content
        .replace(/\s+/g, " ")
        .slice(0, 90)}…`,
    );
  }
  console.log("\nPHASE 1 GATE: PASS");

  await pool().end();
}

main().catch(async (err) => {
  console.error(`\nPHASE 1 GATE: FAIL — ${err instanceof Error ? err.message : String(err)}`);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
