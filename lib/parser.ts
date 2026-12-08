import * as XLSX from "xlsx";
import type { HoldingInput, HoldingsFileMeta, Portfolio } from "./types";

/**
 * Zerodha console holdings parser.
 *
 * Deliberately the ONLY place that knows about broker spreadsheet layout.
 * To add Groww/Upstox later, add a sibling module and route by header
 * signature — nothing downstream changes.
 */

const REQUIRED_HEADERS = ["symbol", "quantity available", "average price"] as const;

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

/** Header lookup that tolerates Zerodha's two variants (Equity vs Combined). */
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
    const joined = rows[i].map((c) => norm(c).toLowerCase()).join("|");
    if (REQUIRED_HEADERS.every((h) => joined.includes(h))) return i;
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

export function parseZerodhaHoldings(buffer: ArrayBuffer | Buffer): Portfolio {
  const data = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  const workbook = XLSX.read(data, { type: "array" });
  const warnings: string[] = [];

  // Prefer "Equity"; Zerodha's "Combined" sheet adds a column and duplicates
  // mutual-fund rows, so it is only a fallback.
  const candidates = [
    ...workbook.SheetNames.filter((n) => /^equity$/i.test(n)),
    ...workbook.SheetNames.filter((n) => !/^equity$/i.test(n)),
  ];

  for (const sheetName of candidates) {
    const rows = sheetToRows(workbook, sheetName);
    const headerIdx = findHeaderRow(rows);
    if (headerIdx === -1) continue;

    const cols = buildColumns(rows[headerIdx]);
    const cSymbol = pick(cols, "symbol")!;
    const cIsin = pick(cols, "isin");
    const cSector = pick(cols, "sector");
    const cInstr = pick(cols, "instrument type");
    const cQty = pick(cols, "quantity available")!;
    const cAvg = pick(cols, "average price")!;
    const cLast = pick(cols, "previous closing price", "closing price", "last price");
    const cPnl = pick(cols, "unrealized p&l", "unrealised p&l");

    if (cLast === undefined) {
      warnings.push(`Sheet "${sheetName}" has no closing-price column; skipped.`);
      continue;
    }

    const holdings: HoldingInput[] = [];
    for (const row of rows.slice(headerIdx + 1)) {
      const symbol = norm(row[cSymbol]).toUpperCase();
      if (!symbol || /^total$/i.test(symbol)) continue;
      const qty = num(row[cQty]);
      if (!Number.isFinite(qty) || qty === 0) continue;

      holdings.push({
        symbol,
        isin: cIsin !== undefined ? norm(row[cIsin]) : "",
        sector: cSector !== undefined ? norm(row[cSector]).toUpperCase() : "UNCLASSIFIED",
        instrumentType: cInstr !== undefined ? norm(row[cInstr]) : undefined,
        quantity: qty,
        averagePrice: num(row[cAvg]),
        lastPrice: num(row[cLast]),
        brokerPnl: cPnl !== undefined ? num(row[cPnl]) : undefined,
      });
    }

    if (holdings.length === 0) {
      warnings.push(`Sheet "${sheetName}" matched headers but contained no holding rows.`);
      continue;
    }

    const summary = readBrokerSummary(rows, headerIdx);
    const invested = holdings.reduce((s, h) => s + h.quantity * h.averagePrice, 0);
    const current = holdings.reduce((s, h) => s + h.quantity * h.lastPrice, 0);
    if (summary?.currentValue && Math.abs(summary.currentValue - current) > 1) {
      warnings.push(
        `Computed value ₹${current.toFixed(2)} differs from file total ₹${summary.currentValue.toFixed(2)}. ` +
          `This usually means the file contains rows outside the ${holdings.length} parsed holdings.`,
      );
    }

    return {
      holdings,
      meta: { broker: "zerodha", sheetName, rowCount: holdings.length, brokerSummary: summary, warnings },
    };
  }

  throw new Error(
    "Could not find a Zerodha holdings table. Expected a sheet containing " +
      '"Symbol", "Quantity Available" and "Average Price" columns.',
  );
}
