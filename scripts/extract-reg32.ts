import fs from "node:fs";
import path from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { loadEnv } from "../lib/env";
import { pool, query } from "../lib/db";
import { reconcileUtilization, type UtilizationRowInput } from "../lib/reg32Lockin";

/**
 * Offline SEBI Reg-32 Annex A extractor.
 *
 *   npx tsx scripts/extract-reg32.ts [--file data/reg32/PINELABS_MAReport_Sep2026.pdf]
 *                                    [--ticker PINELABS] [--dry-run]
 *
 * The PDF text layer is parsed locally; no model is involved. Rows are
 * citation-locked to their source page and only written when
 * utilised + unutilised reconciles with the revised allocation within ±0.5%.
 * If no report exists the script writes nothing and the UI shows an honest
 * empty state.
 */

interface ParsedRow extends UtilizationRowInput {
  itemCode: string;
  pageNumber: number;
  originalText: string;
  utilizedDuringQuarterCr: number | null;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
function flag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

const NUM = /^(?:Nil|NIL|-|–|—|\d[\d,]*(?:\.\d+)?)$/;
const ITEM = /^(\d{1,2}[a-z]?\.?)(?:\s+(.*))?$/i;
const SKIP = /^(?:CARE Ratings Limited|Sr\.?|No\.?|Item|Head|Source of|information)/i;

function toNum(text: string): number | null {
  if (/^(nil|-|–|—)$/i.test(text.trim())) return 0;
  const n = Number(text.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

function cleanName(lines: string[]): string {
  return lines
    .join(" ")
    .replace(/Chartered Accountant[\s\S]*$/i, "")
    .replace(/certificate\*?[\s\S]*$/i, "")
    .replace(/\s+/g, " ")
    .replace(/[\s,;:-]+$/, "")
    .trim();
}

/**
 * Parses the "(ii) Progress in the objects" table. PDF.js emits column values
 * as a single numeric line and leaves the object name on preceding lines, so
 * the parser walks item codes and accumulates name fragments until the numeric
 * row appears. It deliberately refuses a row without all five numbers.
 */
function parseProgressRows(pages: string[]): ParsedRow[] {
  const rows: ParsedRow[] = [];
  let inSection = false;
  let current: { code: string; name: string[]; page: number } | null = null;

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const page = pages[pageIndex];
    if (/\(ii\)\s*Progress in the objects/i.test(page)) inSection = true;
    if (!inSection) continue;

    for (const rawLine of page.split("\n")) {
      const line = rawLine.replace(/\s+/g, " ").trim();
      if (!line) continue;
      if (/^Total\s+/i.test(line)) {
        inSection = false;
        current = null;
        break;
      }
      if (SKIP.test(line)) continue;

      const numericMatch = line.match(
        /^(Nil|\d[\d,]*(?:\.\d+)?)\s+(Nil|\d[\d,]*(?:\.\d+)?)\s+(Nil|\d[\d,]*(?:\.\d+)?)\s+(Nil|\d[\d,]*(?:\.\d+)?)\s+(Nil|\d[\d,]*(?:\.\d+)?)(?:\s|$)/i,
      );
      // A progress row is exactly five numeric columns; other numbers in
      // narrative comments are ignored.
      if (numericMatch) {
        if (!current) continue;
        const [proposed, beginning, during, end, unutilized] = numericMatch.slice(1, 6).map(toNum);
        const name = cleanName(current.name);
        if (!name) continue;
        // Parent rows only: 4 and its 4a/4b/4c children cover the same rupees,
        // and storing both would double-count the total.
        if (/[a-z]/i.test(current.code)) {
          current = null;
          continue;
        }
        rows.push({
          itemCode: current.code,
          pageNumber: current.page + 1,
          objectName: name,
          originalAllocationCr: proposed,
          revisedAllocationCr: proposed,
          utilizedCumulativeCr: end,
          unutilizedCr: unutilized,
          deviationFlag: false,
          monitoringAgencyRemarks: null,
          originalText: line,
          utilizedDuringQuarterCr: during,
        });
        void beginning;
        current = null;
        continue;
      }

      const item = line.match(ITEM);
      if (item && !/^\d+\.\d/.test(line)) {
        const code = item[1].replace(/\.$/, "");
        // Only accept the table's own item codes; a stray "1" in a comment is
        // harmless because the next numeric row is what creates the record.
        if (/^\d{1,2}[a-z]?$/i.test(code)) {
          current = { code, name: item[2] ? [item[2]] : [], page: pageIndex };
          continue;
        }
      }
      if (current) {
        // Ignore header fragments and source-credit lines.
        if (/^(Chartered|certificate|Management|statements|Bank|Offer|Document)/i.test(line)) continue;
        if (/^(No|comments|Nil utilisation|Entire utilisation|All the payments)/i.test(line)) continue;
        current.name.push(line);
      }
    }
  }
  return rows;
}

function derivePeriod(pages: string[]): string {
  const hay = pages.join("\n");
  const ended = hay.match(/quarter ended ([A-Z][a-z]+) (\d{1,2}),? (\d{4})/i);
  if (ended) {
    const month = ended[1];
    const year = Number(ended[3]);
    const q = /March/i.test(month) ? 4 : /June/i.test(month) ? 1 : /September/i.test(month) ? 2 : 3;
    // Indian fiscal year: April 2026–March 2027 is FY27.
    const fy = month.match(/January|February|March/i) ? year % 100 : (year + 1) % 100;
    return `Q${q} FY${String(fy).padStart(2, "0")}`;
  }
  return "Q? FY??";
}

async function resolveIsin(ticker: string): Promise<string | null> {
  const bySymbol = await query<{ isin: string }>(
    `select isin from instruments where upper(nse_symbol) = $1 and isin is not null limit 1`,
    [ticker.toUpperCase()],
  );
  if (bySymbol[0]?.isin) return bySymbol[0].isin;
  const byChunks = await query<{ isin: string }>(
    `select isin from filing_chunks where upper(ticker) = $1 and isin is not null limit 1`,
    [ticker.toUpperCase()],
  );
  return byChunks[0]?.isin ?? null;
}

async function main() {
  loadEnv();
  const explicit = arg("file");
  const regDir = path.join(process.cwd(), "data", "reg32");
  const files = explicit
    ? [explicit]
    : fs.existsSync(regDir)
      ? fs
          .readdirSync(regDir)
          .filter((f) => f.toLowerCase().endsWith(".pdf"))
          .map((f) => path.join("data", "reg32", f))
      : [];

  if (files.length === 0) {
    console.log("No Reg-32 monitoring-agency PDFs in data/reg32. Nothing to do; the UI will show an empty state.");
    return;
  }

  let written = 0;
  let attempted = 0;
  let failed = 0;
  for (const rel of files) {
    const label = path.basename(rel);
    attempted += 1;
    try {
      const file = path.isAbsolute(rel) ? rel : path.join(process.cwd(), rel);
      const buffer = fs.readFileSync(file);
      const pdf = await getDocumentProxy(new Uint8Array(buffer));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = (text as string[]).map((t) => String(t ?? ""));

      const ticker = (arg("ticker") ?? path.basename(file).split(/[_-]/)[0]).toUpperCase();
      const isin = await resolveIsin(ticker);
      if (!isin) {
        console.log(`${ticker}: no ISIN in instruments/filings; refused (cannot attach a report to an unknown company).`);
        continue;
      }
      const fiscalPeriod = derivePeriod(pages);
      const sourceDocId = `REG32:${ticker}:${fiscalPeriod.replace(/\s+/g, "")}:${path.basename(file)}`;
      const rows = parseProgressRows(pages);
      if (rows.length === 0) {
        console.log(`${ticker}: progress table not found; nothing written.`);
        continue;
      }

      const check = reconcileUtilization(rows);
      console.log(`\n${ticker} · ${fiscalPeriod} · ${path.basename(file)}`);
      console.log(`  rows parsed: ${rows.length} · reconciled ${check.reconciledRows}/${check.checkedRows} (±${check.tolerancePct}%)`);
      console.log(
        `  original ₹${check.totals.originalCr.toFixed(2)} Cr · utilised ₹${check.totals.utilizedCr.toFixed(2)} Cr · unutilised ₹${check.totals.unutilizedCr.toFixed(2)} Cr (${check.totals.unutilizedPct?.toFixed(2) ?? "—"}%)`,
      );
      const pageByName = new Map(rows.map((r) => [r.objectName, r.pageNumber]));
      for (const row of check.rows) {
        console.log(
          `  ${row.reconciles === false ? "FAIL" : "ok  "} ${row.objectName.slice(0, 62).padEnd(62)} p${pageByName.get(row.objectName) ?? "?"} · ₹${row.originalAllocationCr ?? "—"} Cr → used ₹${row.utilizedCumulativeCr ?? "—"} Cr · idle ₹${row.unutilizedCr ?? "—"} Cr`,
        );
      }
      if (!check.allReconciled) {
        console.log("  refused: at least one row does not reconcile; no data written.");
        continue;
      }
      if (flag("dry-run")) {
        console.log("  dry run: not written");
        continue;
      }

      await query(`delete from ipo_proceeds_utilization where isin = $1 and fiscal_period = $2 and source_doc_id = $3`, [
        isin,
        fiscalPeriod,
        sourceDocId,
      ]);
      for (const row of check.rows) {
        await query(
          `insert into ipo_proceeds_utilization
             (isin, fiscal_period, source_doc_id, object_name,
              original_allocation_cr, revised_allocation_cr, utilized_cumulative_cr,
              unutilized_cr, deviation_flag, monitoring_agency_remarks, updated_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`,
          [
            isin,
            fiscalPeriod,
            sourceDocId,
            row.objectName,
            row.originalAllocationCr,
            row.revisedAllocationCr,
            row.utilizedCumulativeCr,
            row.unutilizedCr,
            row.deviationFlag,
            row.monitoringAgencyRemarks,
          ],
        );
        written += 1;
      }
      console.log(`  written ${check.rows.length} rows to ipo_proceeds_utilization`);
    } catch (err) {
      failed += 1;
      console.error(`${label}: FAILED · ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\n${written} utilisation rows persisted.`);
  await pool().end();
  if (attempted > 0 && failed === attempted) process.exitCode = 1;
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
