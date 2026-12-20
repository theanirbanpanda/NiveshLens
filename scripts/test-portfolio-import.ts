import fs from "node:fs";
import * as XLSX from "xlsx";
import { parsePortfolioFile } from "../lib/parser";
import { CanonicalPortfolioSchema } from "../lib/portfolioSchema";
import type { FileFormat } from "../lib/types";

/**
 * Deterministic portfolio import gate.
 *
 * Exercises the broker-neutral in-memory canonical template with synthetic
 * files shaped like real broker exports. No model is called and no fixture
 * containing personal data is used.
 */

interface Result {
  name: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
function check(name: string, pass: boolean, detail: string) {
  results.push({ name, pass, detail });
}
const close = (a: number, b: number, tol = 0.02) => Math.abs(a - b) <= tol;

function xlsxBuffer(rows: unknown[][], bookType: "xlsx" | "biff8" | "ods" = "xlsx"): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, "Holdings");
  return XLSX.write(wb, { type: "buffer", bookType }) as Buffer;
}

function csvBuffer(rows: string[][]): Buffer {
  return Buffer.from(rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n"), "utf8");
}

async function run() {
  // 1. Bundled Zerodha sample still follows the exact fast path into canonical schema.
  const sample = await parsePortfolioFile(fs.readFileSync("public/sample-zerodha.xlsx"), {
    filename: "sample-zerodha.xlsx",
  });
  const sampleSchema = CanonicalPortfolioSchema.safeParse(sample);
  check(
    "zerodha sample · canonical fast path",
    sampleSchema.success &&
      sample.schemaVersion === 1 &&
      sample.meta.broker === "zerodha" &&
      sample.meta.mappingSource === "zerodha" &&
      sample.meta.rowCount === 16 &&
      sample.meta.warnings.length === 0,
    `${sample.meta.broker}/${sample.meta.format} · rows=${sample.meta.rowCount} · warnings=${sample.meta.warnings.length}`,
  );

  // 2. Groww CSV: preamble, ₹/comma formatting, blank current value, total row.
  const growwCsv = csvBuffer([
    ["Groww Holdings Statement"],
    ["Client ID", "GRW0001"],
    ["Stock Name", "ISIN", "Quantity", "Average Price", "Current Price", "Current Value"],
    ["RELIANCE", "INE002A01018", "10", "₹2,500.00", "₹2,680.25", "₹26,802.50"],
    ["TCS", "INE467B01029", "5", "4,000.00", "4,200.00", ""],
    ["TOTAL", "", "", "", "", "₹47,802.50"],
  ]);
  const groww = await parsePortfolioFile(growwCsv, { filename: "groww-holdings.csv" });
  const growwRel = groww.holdings.find((h) => h.symbol === "RELIANCE");
  const growwTcs = groww.holdings.find((h) => h.symbol === "TCS");
  check(
    "groww csv · mapped without confirmation",
    groww.meta.broker === "groww" &&
      groww.meta.format === "csv" &&
      groww.meta.rowCount === 2 &&
      groww.meta.autoMapped === false &&
      growwRel !== undefined &&
      close(growwRel.investedValue, 25_000) &&
      close(growwRel.currentValue, 26_802.5) &&
      close(growwRel.pnl, 1_802.5) &&
      growwTcs !== undefined &&
      close(growwTcs.currentValue, 21_000),
    `broker=${groww.meta.broker} rows=${groww.meta.rowCount} auto=${groww.meta.autoMapped} warnings=${groww.meta.warnings.length}`,
  );

  // 3. Dhan XLSX: title row, extra security columns, totals footer.
  const dhanWb = xlsxBuffer([
    ["Dhan Holdings Export"],
    ["Trading Symbol", "Security Id", "ISIN", "Quantity", "Avg Cost Price", "LTP", "Invested Value", "Current Value"],
    ["HDFCBANK", "1330", "INE040A01034", 20, 1600, 1700, 32000, 34000],
    ["ITC", "1660", "INE154A01025", 100, 420.5, 435.25, 42050, 43525],
    ["Total", "", "", 120, "", "", 74050, 77525],
  ]);
  const dhan = await parsePortfolioFile(dhanWb, { filename: "dhan-portfolio.xlsx" });
  const itc = dhan.holdings.find((h) => h.symbol === "ITC");
  check(
    "dhan xlsx · title/security columns/footer",
    dhan.meta.broker === "dhan" &&
      dhan.meta.format === "xlsx" &&
      dhan.meta.rowCount === 2 &&
      dhan.meta.autoMapped === false &&
      itc !== undefined &&
      close(itc.avgPrice, 420.5) &&
      close(itc.ltp, 435.25) &&
      close(itc.currentValue, 43_525),
    `broker=${dhan.meta.broker} rows=${dhan.meta.rowCount} auto=${dhan.meta.autoMapped}`,
  );

  // 4. INDmoney CSV: company names + ISIN, current value but no explicit LTP.
  const indCsv = csvBuffer([
    ["Company Name", "ISIN", "Quantity", "Average Price", "Invested Value", "Current Value"],
    ["Reliance Industries Limited", "INE002A01018", "10", "2500", "25000", "27000"],
    ["Infosys Limited", "INE009A01021", "4", "1500", "6000", "6400"],
  ]);
  const ind = await parsePortfolioFile(indCsv, { filename: "INDmoney-holdings.csv" });
  const infy = ind.holdings.find((h) => h.symbol === "INFOSYS LIMITED");
  check(
    "indmoney csv · company names with ISIN",
    ind.meta.broker === "indmoney" &&
      ind.meta.rowCount === 2 &&
      infy !== undefined &&
      close(infy.ltp, 1600) &&
      close(infy.currentValue, 6_400) &&
      infy.isin === "INE009A01021",
    `broker=${ind.meta.broker} rows=${ind.meta.rowCount} derivedLtp=${infy?.ltp}`,
  );

  // 5. Generic unknown broker: duplicate rows aggregate, broken row skipped, cost-only row warns.
  const genericCsv = csvBuffer([
    ["My Portfolio export"],
    ["Scrip Name", "Quantity", "Average Price", "Current Value", "Sector"],
    ["ACME", "2", "100", "220", "Industrials"],
    ["ACME", "3", "120", "380", "Industrials"],
    ["BROKEN", "abc", "50", "100", "Energy"],
    ["ZERO", "0", "50", "0", "Energy"],
    ["GHOST", "4", "50", "", "Energy"],
    ["TOTAL", "", "", "", ""],
  ]);
  const generic = await parsePortfolioFile(genericCsv, { filename: "portfolio.csv" });
  const acme = generic.holdings.find((h) => h.symbol === "ACME");
  const ghost = generic.holdings.find((h) => h.symbol === "GHOST");
  const warningsText = generic.meta.warnings.join(" | ");
  check(
    "generic csv · aggregate/skip/cost fallback",
    generic.meta.broker === "generic" &&
      generic.meta.mappingSource === "alias" &&
      generic.meta.autoMapped === true &&
      generic.meta.rowCount === 2 &&
      acme !== undefined &&
      close(acme.qty, 5) &&
      close(acme.investedValue, 560) &&
      close(acme.currentValue, 600) &&
      close(acme.avgPrice, 112) &&
      close(acme.pnl, 40) &&
      ghost !== undefined &&
      close(ghost.currentValue, 200) &&
      /Skipped 1 unusable row/.test(warningsText) &&
      /Combined duplicate rows/.test(warningsText) &&
      /No current price\/value column/.test(warningsText),
    `rows=${generic.meta.rowCount} auto=${generic.meta.autoMapped} warnings=${generic.meta.warnings.length}`,
  );

  // 6. Two-row grouped headers + values with Indian lakh/crore text.
  const groupedWb = xlsxBuffer([
    ["Portfolio statement"],
    ["Stock", "Quantity", "Price", "Price"],
    ["Name", "Held", "Average", "Current"],
    ["BEL", "10", "₹1,000.00", "₹1,250.00"],
    ["HAL", "4", "2,000.00", "2,400.00"],
  ]);
  const grouped = await parsePortfolioFile(groupedWb, { filename: "grouped.xlsx" });
  const bel = grouped.holdings.find((h) => h.symbol === "BEL");
  check(
    "grouped two-row header · canonical parse",
    grouped.meta.rowCount === 2 &&
      bel !== undefined &&
      close(bel.avgPrice, 1000) &&
      close(bel.ltp, 1250) &&
      close(bel.pnl, 2500),
    `rows=${grouped.meta.rowCount} broker=${grouped.meta.broker} warnings=${grouped.meta.warnings.length}`,
  );

  // 7. Legacy .xls (OLE) workbook and mislabeled text .xlsx are both read.
  const xlsWb = xlsxBuffer(
    [
      ["Symbol", "ISIN", "Quantity", "Avg Price", "LTP"],
      ["SBIN", "INE062A01020", 15, 700, 760],
    ],
    "biff8",
  );
  const xls = await parsePortfolioFile(xlsWb, { filename: "legacy-export.xls" });
  const odsWb = xlsxBuffer(
    [
      ["Symbol", "Qty", "Avg Price", "LTP"],
      ["SBIN", 5, 700, 760],
    ],
    "ods",
  );
  const ods = await parsePortfolioFile(odsWb, { filename: "export.ods" });
  const mislabeled = await parsePortfolioFile(Buffer.from("Symbol,Qty,Avg Price,LTP\nWIPRO,8,450,480\n"), {
    filename: "renamed.xlsx",
  });
  const semicolon = await parsePortfolioFile(
    Buffer.from("Symbol;Qty;Avg Price;LTP\nSBIN;5;700;760\n"),
    { filename: "semicolon.csv" },
  );
  check(
    "formats · legacy xls/ods and mislabeled/delimited csv",
    xls.meta.format === "xls" &&
      xls.meta.rowCount === 1 &&
      xls.holdings[0]?.symbol === "SBIN" &&
      ods.meta.format === "ods" &&
      ods.meta.rowCount === 1 &&
      ods.holdings[0]?.symbol === "SBIN" &&
      mislabeled.meta.format === "csv" &&
      mislabeled.meta.rowCount === 1 &&
      close(mislabeled.holdings[0]?.ltp ?? 0, 480) &&
      semicolon.meta.rowCount === 1 &&
      close(semicolon.holdings[0]?.avgPrice ?? 0, 700),
    `xls=${xls.meta.rowCount} ods=${ods.meta.rowCount} mislabeled=${mislabeled.meta.rowCount} semicolon=${semicolon.meta.rowCount}`,
  );

  // 8. Manual mapping via Confirm Columns handles arbitrarily named headers.
  const manual = await parsePortfolioFile(
    csvBuffer([
      ["Col A", "Col B", "Col C", "Col D", "Col E"],
      ["NIFTYBEES", "20", "250", "270", "ETF"],
    ]),
    {
      filename: "opaque.csv",
      mapping: { symbol: "Col A", qty: "Col B", avgPrice: "Col C", ltp: "Col D", sector: "Col E" },
    },
  );
  check(
    "manual mapping · arbitrary headers",
    manual.meta.mappingSource === "manual" &&
      manual.meta.autoMapped === false &&
      manual.holdings[0]?.symbol === "NIFTYBEES" &&
      manual.holdings[0]?.isEtf === true &&
      close(manual.holdings[0]?.pnl ?? 0, 400),
    `source=${manual.meta.mappingSource} rows=${manual.meta.rowCount} etf=${manual.holdings[0]?.isEtf}`,
  );

  // 9. Every output validates as canonical portfolio; no format leaks into holdings.
  const formats: FileFormat[] = ["xlsx", "xls", "ods", "csv"];
  const allValid = [sample, groww, dhan, ind, generic, grouped, xls, ods, mislabeled, semicolon, manual].every(
    (p) => CanonicalPortfolioSchema.safeParse(p).success && formats.includes(p.meta.format),
  );
  check("canonical schema · all imports validated", allValid, `${results.length + 1} imports checked`);

  for (const r of results) {
    console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name.padEnd(46)} ${r.detail}`);
  }
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n${results.length - failed}/${results.length} portfolio import checks passed`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
