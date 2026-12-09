import * as XLSX from "xlsx";
import { z } from "zod";
import type { HoldingsFileMeta, ParsedHolding, ParsedPortfolio } from "./types";

/**
 * Zerodha console holdings parser.
 *
 * Deliberately the ONLY place that knows about broker spreadsheet layout.
 * To add Groww/Upstox later, add a sibling module and route by header
 * signature — nothing downstream changes.
 *
 * The header row is found dynamically ("Symbol" + "ISIN"), so every metadata
 * row above it (client ID, statement date, summary block) is discarded without
 * ever being interpreted as a holding.
 */

const HoldingSchema = z.object({
  symbol: z.string().min(1),
  isin: z.string(),
  sector: z.string().min(1),
  qty: z.number().finite().positive(),
  avgPrice: z.number().finite().nonnegative(),
  ltp: z.number().finite().nonnegative(),
  investedValue: z.number().finite(),
  currentValue: z.number().finite(),
  pnl: z.number().finite(),
  pnlPct: z.number().finite(),
  isEtf: z.boolean(),
});

const HoldingsSchema = z.array(HoldingSchema);

const EPSILON = 1e-9;
const round2 = (n: number) => Math.round((n + Math.sign(n) * EPSILON) * 100) / 100;

function norm(v: unknown): string {
  return String(v ?? "")
    .replace(/\u00a0/g, " ")
    .trim();
}

function num(v: unknown): number {
  if (typeof v === "number") return v;
  const cleaned = norm(v).replace(/[₹,\s]/g, "");
  if (cleaned === "" || cleaned === "-") return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/** Header lookup that tolerates Zerodha's Equity vs Combined variants. */
function buildColumns(headerRow: unknown[]): Record<string, number> {
  const map: Record<string, number> = {};
  headerRow.forEach((cell, i) => {
    const key = norm(cell).toLowerCase();
    if (key) map[key] = i;
  });
  return map;
}

function pick(cols: Record<string, number>, ...candidates: string[]): number | undefined {
  for (const c of candidates) {
    const k = c.toLowerCase();
    if (k in cols) return cols[k];
  }
  return undefined;
}

function findHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 80); i++) {
    const cells = rows[i].map((c) => norm(c).toLowerCase());
    if (cells.includes("symbol") && cells.includes("isin")) return i;
  }
  return -1;
}

function sheetToRows(workbook: XLSX.WorkBook, name: string): unknown[][] {
  const sheet = workbook.Sheets[name];
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: "",
    blankrows: true,
  });
}

/**
 * Reads the key/value summary block Zerodha prints above the table.
 * Only rows ABOVE the holdings header are considered, and the value cell must
 * parse as a number — otherwise the table header ("Unrealized P&L") would be
 * mistaken for a summary row.
 */
function readBrokerSummary(rows: unknown[][], headerIdx: number): HoldingsFileMeta["brokerSummary"] | undefined {
  const wanted: Array<[RegExp, keyof NonNullable<HoldingsFileMeta["brokerSummary"]>]> = [
    [/^invested/i, "invested"],
    [/^present value|^current value/i, "currentValue"],
    [/^unrealized p&l$|^unrealised p&l$/i, "pnl"],
    [/^unrealized p&l pct|^unrealised p&l pct/i, "pnlPct"],
  ];
  const out: NonNullable<HoldingsFileMeta["brokerSummary"]> = {};
  let found = false;

  for (const row of rows.slice(0, Math.max(headerIdx, 0))) {
    for (let i = 0; i < row.length; i++) {
      const label = norm(row[i]);
      if (!label) continue;
      for (const [re, key] of wanted) {
        if (!re.test(label)) continue;
        const raw = norm(row[i + 1]).replace(/[₹,\s]/g, "");
        if (raw === "" || !Number.isFinite(Number(raw))) continue;
        out[key] = num(row[i + 1]);
        found = true;
      }
    }
  }
  return found ? out : undefined;
}

/**
 * Phase 1 contract: Zod-validated array of holdings.
 * Throws if the workbook does not contain a Zerodha holdings table or if any
 * row produces a non-finite number. Never returns NaN.
 */
export function parseZerodhaHoldings(buffer: ArrayBuffer | Buffer): ParsedHolding[] {
  return parseZerodhaFile(buffer).holdings;
}

/**
 * Same parser plus the file-level metadata the Phase 3 UI needs (sheet name,
 * broker totals, reconciliation warnings).
 */
export function parseZerodhaFile(buffer: ArrayBuffer | Buffer): ParsedPortfolio {
  const data = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  const workbook = XLSX.read(data, { type: "array" });
  const warnings: string[] = [];

  // "Equity" is the contract; other sheets are only a tolerant fallback.
  const candidates = [
    ...workbook.SheetNames.filter((n) => /^equity$/i.test(n)),
    ...workbook.SheetNames.filter((n) => !/^equity$/i.test(n)),
  ];

  for (const sheetName of candidates) {
    const rows = sheetToRows(workbook, sheetName);
    const headerIdx = findHeaderRow(rows);
    if (headerIdx === -1) continue;

    const cols = buildColumns(rows[headerIdx]);
    const cSymbol = pick(cols, "symbol");
    const cIsin = pick(cols, "isin");
    const cSector = pick(cols, "sector");
    const cQty = pick(cols, "quantity available", "quantity");
    const cAvg = pick(cols, "average price", "avg price");
    const cLtp = pick(cols, "previous closing price", "closing price", "last price", "ltp");

    if (cSymbol === undefined || cIsin === undefined || cQty === undefined || cAvg === undefined || cLtp === undefined) {
      warnings.push(`Sheet "${sheetName}" matched Symbol/ISIN but lacks quantity, average price or LTP columns; skipped.`);
      continue;
    }

    const holdings: ParsedHolding[] = [];
    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const symbol = norm(row[cSymbol]).toUpperCase();
      if (!symbol || /^(total|grand total)$/i.test(symbol)) continue;

      const qty = num(row[cQty]);
      if (!Number.isFinite(qty) || qty === 0) continue;

      const avgPrice = num(row[cAvg]);
      const ltp = num(row[cLtp]);
      if (!Number.isFinite(avgPrice) || !Number.isFinite(ltp) || avgPrice < 0 || ltp < 0) {
        throw new Error(`Non-finite price on ${sheetName} row ${r + 1} for ${symbol}: avg=${row[cAvg]}, ltp=${row[cLtp]}`);
      }

      const investedValue = round2(qty * avgPrice);
      const currentValue = round2(qty * ltp);
      const pnl = round2(currentValue - investedValue);
      const pnlPct = investedValue > 0 ? round2((pnl / investedValue) * 100) : 0;
      const sector = (cSector !== undefined ? norm(row[cSector]) : "") || "UNCLASSIFIED";

      // Contract: ETF iff the sector column says ETF.
      const candidate = {
        symbol,
        isin: norm(row[cIsin]),
        sector: sector.toUpperCase(),
        qty,
        avgPrice,
        ltp,
        investedValue,
        currentValue,
        pnl,
        pnlPct,
        isEtf: sector.toUpperCase() === "ETF",
      };

      const parsed = HoldingSchema.safeParse(candidate);
      if (!parsed.success) {
        throw new Error(
          `Invalid holding on ${sheetName} row ${r + 1} (${symbol}): ${parsed.error.issues
            .map((i) => `${i.path.join(".")} ${i.message}`)
            .join("; ")}`,
        );
      }
      holdings.push(parsed.data);
    }

    if (holdings.length === 0) {
      warnings.push(`Sheet "${sheetName}" matched headers but contained no holding rows.`);
      continue;
    }

    const validated = HoldingsSchema.parse(holdings);
    const summary = readBrokerSummary(rows, headerIdx);
    const current = round2(validated.reduce((s, h) => s + h.currentValue, 0));
    if (summary?.currentValue && Math.abs(summary.currentValue - current) > 1) {
      warnings.push(
        `Computed value ₹${current.toFixed(2)} differs from file total ₹${summary.currentValue.toFixed(2)}. ` +
          `This usually means the file contains rows outside the ${validated.length} parsed holdings.`,
      );
    }

    return {
      holdings: validated,
      meta: { broker: "zerodha", sheetName, rowCount: validated.length, brokerSummary: summary, warnings },
    };
  }

  throw new Error(
    "Could not find a Zerodha holdings table. Expected the Equity sheet with " +
      '"Symbol", "ISIN", "Quantity Available", "Average Price" and "Previous Closing Price" columns.',
  );
}
