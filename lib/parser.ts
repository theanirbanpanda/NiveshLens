import * as XLSX from "xlsx";
import { z } from "zod";
import { callLLMWithFallback } from "./llm";
import type {
  FileFormat,
  HoldingsFileMeta,
  MappingSource,
  ParsedHolding,
  ParsedPortfolio,
} from "./types";

/**
 * Portfolio parser.
 *
 * Fast path: Zerodha Console .xlsx, detected by the exact "Symbol"+"ISIN"
 * header. That path is untouched, so the Phase 1 gate and reconciliation keep
 * working byte-for-byte.
 *
 * Universal path: any .xlsx or .csv a recruiter might hand us.
 *   A. scan for the real header row above the junk/metadata block
 *   B. match logical columns through an alias dictionary
 *   C. if required columns are still missing, send ONLY the header row and
 *      value shapes for two sample rows (no cell text, so no PII) to the model
 *      and ask it to infer the column indices
 *   D. return the mapping so the UI can ask for a 1-click confirmation
 *
 * This is the only module that knows about spreadsheet layouts. Broker
 * additions (Groww, Upstox) can be dropped in as another alias set.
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
  qtyLongTerm: z.number().finite().nonnegative().optional(),
  reportedPnl: z.number().finite().optional(),
});

const HoldingsSchema = z.array(HoldingSchema);

const EPSILON = 1e-9;
const round2 = (n: number) => Math.round((n + Math.sign(n) * EPSILON) * 100) / 100;

export const COLUMN_KEYS = [
  "symbol",
  "isin",
  "sector",
  "qty",
  "avgPrice",
  "ltp",
  "investedValue",
  "currentValue",
] as const;

export type ColumnKey = (typeof COLUMN_KEYS)[number];

const HEADER_ALIASES: Record<ColumnKey, string[]> = {
  symbol: [
    "symbol",
    "ticker",
    "scrip",
    "scrip name",
    "stock",
    "stock name",
    "company",
    "company name",
    "security",
    "security name",
    "instrument",
    "name",
  ],
  isin: ["isin", "isin code", "isin no"],
  sector: ["sector", "industry", "segment", "asset class", "instrument type", "category"],
  qty: ["qty", "quantity", "quantity available", "shares", "units", "no of shares", "no. of shares", "holding qty"],
  avgPrice: [
    "avg price",
    "average price",
    "avg buy price",
    "buy price",
    "purchase price",
    "cost price",
    "avg cost",
    "average cost",
    "cost",
    "buy avg",
  ],
  ltp: [
    "ltp",
    "last price",
    "last traded price",
    "current price",
    "market price",
    "current market price",
    "cmp",
    "closing price",
    "previous closing price",
    "price",
  ],
  investedValue: ["invested", "invested value", "amount invested", "cost value", "total cost", "investment"],
  currentValue: ["current value", "present value", "market value", "value", "valuation"],
};

const REQUIRED: ColumnKey[] = ["symbol", "qty"];

function norm(v: unknown): string {
  return String(v ?? "")
    .replace(/\u00a0/g, " ")
    .trim();
}

function normHeader(v: unknown): string {
  return norm(v)
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();
}

function num(v: unknown): number {
  if (typeof v === "number") return v;
  const cleaned = norm(v).replace(/[₹,\s]/g, "");
  if (cleaned === "" || cleaned === "-") return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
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

function findZerodhaHeaderRow(rows: unknown[][]): number {
  for (let i = 0; i < Math.min(rows.length, 80); i++) {
    const cells = rows[i].map((c) => norm(c).toLowerCase());
    if (cells.includes("symbol") && cells.includes("isin")) return i;
  }
  return -1;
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

function findHeaderRow(rows: unknown[][]): number {
  return findZerodhaHeaderRow(rows);
}

/* --------------------------------------------------- statement identity */

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/** Parses a printed date into ISO YYYY-MM-DD; returns null when it is not a date. */
function isoDate(raw: string): string | null {
  const s = raw.trim().replace(/[.,;]+$/, "");
  const pad = (v: string) => v.padStart(2, "0");
  const valid = (y: string, m: string, d: string) => {
    const month = Number(m);
    const day = Number(d);
    if (Number(y) < 1900 || Number(y) > 2200) return null;
    if (month < 1 || month > 12) return null;
    if (day < 1 || day > 31) return null;
    return `${y}-${pad(m)}-${pad(d)}`;
  };

  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) return valid(iso[1], iso[2], iso[3]);

  // Indian statements print day first: 08-12-2026 or 08/12/2026.
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) return valid(dmy[3], dmy[2], dmy[1]);

  const words = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})$/);
  if (words) {
    const m = MONTHS[words[2].slice(0, 3).toLowerCase()];
    if (m) return valid(words[3], m, words[1]);
  }
  return null;
}

function cleanClientId(raw: unknown): string | undefined {
  const value = norm(raw).replace(/^["'`]|["'`]$/g, "").trim();
  if (!value) return undefined;
  // A client id is a short code, not a sentence. Anything long or spaced is
  // some other banner cell and must not be presented as an identity.
  if (value.length > 32 || /\s{2,}/.test(value)) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) return undefined;
  return value;
}

/**
 * Reads the client id and statement date from the banner rows above the
 * holdings header. Strictly literal: if the file does not print "Client ID"
 * followed by a code, or a date after "as on", the field stays absent.
 */
function readStatementIdentity(
  rows: unknown[][],
  headerIdx: number,
): Pick<HoldingsFileMeta, "clientId" | "asOfDate"> {
  const out: Pick<HoldingsFileMeta, "clientId" | "asOfDate"> = {};
  const banner = rows.slice(0, Math.max(headerIdx, 0));

  for (const row of banner) {
    for (let i = 0; i < row.length; i++) {
      const cell = norm(row[i]);
      if (!cell) continue;

      if (out.clientId === undefined) {
        const inline = cell.match(/^client\s*(?:id|code)\s*[:#-]\s*(.+)$/i);
        if (inline) {
          out.clientId = cleanClientId(inline[1]);
        } else if (/^client\s*(?:id|code)$/i.test(cell)) {
          for (let j = i + 1; j < row.length; j++) {
            const candidate = cleanClientId(row[j]);
            if (candidate) {
              out.clientId = candidate;
              break;
            }
          }
        }
      }

      if (out.asOfDate === undefined) {
        const asOn = cell.match(/\bas\s+on\s+(.+)$/i);
        if (asOn) {
          out.asOfDate = isoDate(asOn[1]) ?? asOn[1].trim();
        }
      }
    }
  }

  return out;
}

/* --------------------------------------------------- universal column match */

interface ColumnMatch {
  index: number;
  header: string;
}

/**
 * Exact alias match first, then guarded substring match. Guards stop
 * "Average Price" being taken as LTP, or "Company ISIN" being taken as the
 * company name.
 */
function matchColumns(headers: unknown[]): Partial<Record<ColumnKey, ColumnMatch>> {
  const normalized = headers.map(normHeader);
  const used = new Set<number>();
  const out: Partial<Record<ColumnKey, ColumnMatch>> = {};

  const claim = (key: ColumnKey, index: number) => {
    if (index < 0 || index >= headers.length || used.has(index)) return;
    out[key] = { index, header: norm(headers[index]) };
    used.add(index);
  };

  // 1. exact matches
  for (const key of COLUMN_KEYS) {
    if (out[key]) continue;
    for (const alias of HEADER_ALIASES[key]) {
      const a = normHeader(alias);
      const idx = normalized.findIndex((h, i) => h === a && !used.has(i));
      if (idx >= 0) {
        claim(key, idx);
        break;
      }
    }
  }

  // 2. guarded substring matches for the remaining keys
  const has = (h: string, ...terms: string[]) => terms.some((t) => h.includes(t));
  for (const key of COLUMN_KEYS) {
    if (out[key]) continue;
    for (let i = 0; i < normalized.length; i++) {
      if (used.has(i)) continue;
      const h = normalized[i];
      if (!h) continue;

      if (key === "symbol") {
        if (has(h, "symbol", "ticker", "scrip", "stock", "company", "security", "instrument")) {
          claim(key, i);
          break;
        }
      } else if (key === "qty") {
        if (has(h, "qty", "quantity", "shares", "units") && !has(h, "price", "value", "amount")) {
          claim(key, i);
          break;
        }
      } else if (key === "avgPrice") {
        if (
          has(h, "avg", "average", "buy", "purchase", "cost") &&
          !has(h, "ltp", "last", "current", "market", "closing", "cmp") &&
          (has(h, "price", "cost", "value") || h === "cost")
        ) {
          claim(key, i);
          break;
        }
      } else if (key === "ltp") {
        if (
          has(h, "ltp", "last", "current", "market", "closing", "cmp", "price") &&
          !has(h, "avg", "average", "buy", "purchase", "cost")
        ) {
          claim(key, i);
          break;
        }
      } else if (key === "investedValue") {
        if (has(h, "invested", "investment", "total cost", "cost value") && !has(h, "current", "market")) {
          claim(key, i);
          break;
        }
      } else if (key === "currentValue") {
        if (has(h, "current value", "present value", "market value", "valuation")) {
          claim(key, i);
          break;
        }
      } else if (key === "sector") {
        if (has(h, "sector", "industry", "segment", "asset class")) {
          claim(key, i);
          break;
        }
      } else if (key === "isin") {
        if (has(h, "isin")) {
          claim(key, i);
          break;
        }
      }
    }
  }

  return out;
}

function countAliasHits(headers: unknown[]): number {
  const normalized = headers.map(normHeader).filter(Boolean);
  if (normalized.length < 3) return 0;
  let hits = 0;
  for (const key of COLUMN_KEYS) {
    if (HEADER_ALIASES[key].some((a) => normalized.includes(normHeader(a)))) hits++;
  }
  // substring fallback so "Avg. Buy Price" still scores
  if (!hits) {
    const joined = normalized.join(" ");
    if (/symbol|scrip|company/.test(joined) && /qty|quantity|shares/.test(joined)) hits = 3;
  }
  return hits;
}

function findUniversalHeaderRow(rows: unknown[][]): { index: number; hits: number } {
  let best = { index: -1, hits: 0 };
  for (let i = 0; i < Math.min(rows.length, 60); i++) {
    const hits = countAliasHits(rows[i]);
    if (hits > best.hits) best = { index: i, hits };
  }
  if (best.hits >= 3) return best;

  // Unknown vocabulary (e.g. "Instrument Name", "Units Held"): fall back to
  // shape. A header row is mostly text, has at least three populated cells,
  // and is followed by a row that is at least partly numeric. The model then
  // resolves the meaning from the header text and value shapes.
  const looksNumeric = (s: string) => /^[₹$]?[\d,.%-]+$/.test(s);
  let shapeBest = { index: -1, score: 0 };
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const cells = rows[i].map(norm).filter(Boolean);
    if (cells.length < 3) continue;
    const textCells = cells.filter((c) => !looksNumeric(c)).length;
    if (textCells < 2) continue;
    const nextCells = (rows[i + 1] ?? []).map(norm).filter(Boolean);
    if (nextCells.length < 2) continue;
    const numericNext = nextCells.filter(looksNumeric).length;
    if (numericNext === 0) continue;
    const score = textCells * 10 + Math.min(numericNext, 5);
    if (score > shapeBest.score) shapeBest = { index: i, score };
  }
  return shapeBest.index >= 0 ? { index: shapeBest.index, hits: 1 } : best;
}

/* ------------------------------------------------ model column inference */

const ColumnMapSchema = z.object({
  symbol: z.number().int().min(0).max(500),
  qty: z.number().int().min(0).max(500),
  avgPrice: z.number().int().min(0).max(500).nullable(),
  ltp: z.number().int().min(0).max(500).nullable(),
  investedValue: z.number().int().min(0).max(500).nullable(),
  currentValue: z.number().int().min(0).max(500).nullable(),
  sector: z.number().int().min(0).max(500).nullable(),
  isin: z.number().int().min(0).max(500).nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(3).max(200),
});

const COLUMN_SYSTEM = `You map spreadsheet columns for an Indian stock portfolio file.

You receive the header row and, for two sample rows, only the VALUE SHAPE of each cell (text/number/empty).
No cell contents are sent, so you cannot see any personal data. Infer which column index holds each field.

Rules:
- Indexes are zero-based.
- "symbol" is the stock ticker or company name. "qty" is the number of shares.
- "avgPrice" is the buy/average cost per share. "ltp" is the current/market price per share.
- "investedValue" and "currentValue" are total rupee amounts for the row, if present.
- Use null when a field is not present.
- Never guess a price column as quantity or vice versa. Confidence must reflect real uncertainty.

Return JSON only: {"symbol":0,"qty":2,"avgPrice":3,"ltp":4,"investedValue":null,"currentValue":null,"sector":5,"isin":null,"confidence":0.9,"reason":"..."}`;

/**
 * Privacy-safe sample: the header row verbatim, then two rows reduced to cell
 * shape only. No names, IDs, emails or amounts leave the server.
 */
function shapeRows(rows: unknown[][], headerIdx: number): { header: string[]; shapes: string[][] } {
  const header = rows[headerIdx].map((c) => norm(c).slice(0, 60));
  const shapes = rows.slice(headerIdx + 1, headerIdx + 3).map((row) =>
    header.map((_, i) => {
      const v = row[i];
      if (v === null || v === undefined || norm(v) === "") return "empty";
      if (typeof v === "number") return Number.isInteger(v) ? "integer" : "decimal";
      const s = norm(v);
      if (/^[₹$]?[\d,.]+%?$/.test(s)) return "numeric-text";
      return `text(${Math.min(s.length, 40)})`;
    }),
  );
  return { header, shapes };
}

async function inferColumnsWithModel(
  rows: unknown[][],
  headerIdx: number,
): Promise<{ mapping: Partial<Record<ColumnKey, number>>; confidence: number; reason: string; provider: string }> {
  const { header, shapes } = shapeRows(rows, headerIdx);
  const user = `Header row (zero-based index -> header):
${header.map((h, i) => `${i}: ${h}`).join("\n")}

Sample value shapes:
${shapes.map((s, r) => `row ${r + 1}: ${s.join(" | ")}`).join("\n")}

Return the JSON mapping.`;

  const result = await callLLMWithFallback(COLUMN_SYSTEM, user, ColumnMapSchema);
  const d = result.data;

  const isNumericShape = (s: string) => s === "integer" || s === "decimal" || s === "numeric-text";
  const isTextShape = (s: string) => s.startsWith("text(");
  const columnShapes = (idx: number) =>
    shapes.map((row) => row[idx]).filter((s): s is string => Boolean(s) && s !== "empty");
  const numericColumn = (idx: number) => {
    const seen = columnShapes(idx);
    return seen.length > 0 && seen.every(isNumericShape);
  };
  const textColumn = (idx: number) => {
    const seen = columnShapes(idx);
    return seen.length > 0 && seen.every((s) => isTextShape(s) || isNumericShape(s));
  };

  const raw: Partial<Record<ColumnKey, number>> = {};
  const usable = (key: ColumnKey, idx: number | null): boolean => {
    if (idx === null || idx === undefined || idx < 0 || idx >= header.length) return false;
    if (key === "symbol" || key === "sector" || key === "isin") return textColumn(idx);
    return numericColumn(idx);
  };

  // Priority order decides who keeps a column if the model points two fields
  // at the same index. Shape checks reject a text column offered as a price.
  const priority: ColumnKey[] = [
    "symbol",
    "qty",
    "avgPrice",
    "ltp",
    "investedValue",
    "currentValue",
    "sector",
    "isin",
  ];
  const claimed = new Set<number>();
  for (const key of priority) {
    const idx = d[key];
    if (!usable(key, idx) || claimed.has(idx as number)) continue;
    raw[key] = idx as number;
    claimed.add(idx as number);
  }

  return { mapping: raw, confidence: d.confidence, reason: d.reason, provider: result.provider };
}

/* --------------------------------------------------------------- assembly */

interface BuildOptions {
  broker: "zerodha" | "generic";
  format: FileFormat;
  sheetName: string;
  rows: unknown[][];
  headerIdx: number;
  columns: Partial<Record<ColumnKey, number>>;
  mapping: Partial<Record<ColumnKey, string>>;
  mappingSource: MappingSource;
  autoMapped: boolean;
  allowMissingIsin: boolean;
}

function buildPortfolio(opts: BuildOptions): ParsedPortfolio {
  const { rows, headerIdx, columns, sheetName } = opts;
  const warnings: string[] = [];

  const cSymbol = columns.symbol;
  const cQty = columns.qty;
  const cAvg = columns.avgPrice;
  const cLtp = columns.ltp;
  const cInvested = columns.investedValue;
  const cCurrent = columns.currentValue;
  const cSector = columns.sector;
  const cIsin = columns.isin;

  // Extra Zerodha columns that are not part of the core price/quantity mapping
  // but are required by the FY26–27 tax engine.
  const extraCols = buildColumns(rows[headerIdx] ?? []);
  const cQtyLong = pick(extraCols, "quantity long term", "qty long term", "long term quantity");
  const cReportedPnl = pick(extraCols, "unrealized p&l", "unrealised p&l");

  if (cSymbol === undefined || cQty === undefined) {
    throw new Error(
      `Could not identify the symbol and quantity columns in "${sheetName}". ` +
        `Detected headers: ${opts.mapping.symbol ?? "?"} / ${opts.mapping.qty ?? "?"}.`,
    );
  }
  const canPrice = (cAvg !== undefined && cLtp !== undefined) || (cInvested !== undefined && cCurrent !== undefined);
  if (!canPrice) {
    throw new Error(
      `Could not identify enough price columns in "${sheetName}". ` +
        `Provide either average price + current price, or invested value + current value.`,
    );
  }
  if (!opts.allowMissingIsin && cIsin === undefined) {
    throw new Error(`"${sheetName}" is missing an ISIN column.`);
  }

  const holdings: ParsedHolding[] = [];
  const seen = new Set<string>();

  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    const symbol = norm(row[cSymbol]).toUpperCase();
    if (!symbol || /^(total|grand total|subtotal|portfolio total)$/i.test(symbol)) continue;

    const qty = num(row[cQty]);
    if (!Number.isFinite(qty) || qty === 0) continue;

    let investedValue = cInvested !== undefined ? num(row[cInvested]) : 0;
    let currentValue = cCurrent !== undefined ? num(row[cCurrent]) : 0;
    let avgPrice = cAvg !== undefined ? num(row[cAvg]) : 0;
    let ltp = cLtp !== undefined ? num(row[cLtp]) : 0;

    if (!avgPrice && investedValue > 0) avgPrice = investedValue / qty;
    if (!ltp && currentValue > 0) ltp = currentValue / qty;
    if (!investedValue) investedValue = round2(qty * avgPrice);
    if (!currentValue) currentValue = round2(qty * ltp);

    if (
      !Number.isFinite(avgPrice) ||
      !Number.isFinite(ltp) ||
      !Number.isFinite(investedValue) ||
      !Number.isFinite(currentValue) ||
      avgPrice < 0 ||
      ltp < 0
    ) {
      throw new Error(`Non-finite price on ${sheetName} row ${r + 1} for ${symbol}.`);
    }

    const pnl = round2(currentValue - investedValue);
    const pnlPct = investedValue > 0 ? round2((pnl / investedValue) * 100) : 0;
    const rawSector = cSector !== undefined ? norm(row[cSector]) : "";
    const sector = (rawSector || "UNCLASSIFIED").toUpperCase();
    const isin = cIsin !== undefined ? norm(row[cIsin]) : "";
    const isEtf =
      sector === "ETF" ||
      /ETF|BEES/i.test(sector) ||
      /ETF|BEES/.test(symbol);

    const candidate = {
      symbol,
      isin,
      sector,
      qty,
      avgPrice: round2(avgPrice),
      ltp: round2(ltp),
      investedValue: round2(investedValue),
      currentValue: round2(currentValue),
      pnl,
      pnlPct,
      isEtf,
      ...(cQtyLong !== undefined ? { qtyLongTerm: Math.max(0, num(row[cQtyLong])) } : {}),
      ...(cReportedPnl !== undefined ? { reportedPnl: num(row[cReportedPnl]) } : {}),
    };

    const parsed = HoldingSchema.safeParse(candidate);
    if (!parsed.success) {
      const reason = parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ");
      throw new Error(`Invalid holding on ${sheetName} row ${r + 1} (${symbol}): ${reason}`);
    }
    if (seen.has(parsed.data.symbol)) {
      warnings.push(`Duplicate symbol ${parsed.data.symbol} on row ${r + 1} was ignored.`);
      continue;
    }
    seen.add(parsed.data.symbol);
    holdings.push(parsed.data);
  }

  if (holdings.length === 0) {
    throw new Error(`"${sheetName}" looked like a holdings table but contained no usable holding rows.`);
  }

  const validated = HoldingsSchema.parse(holdings);
  const summary = readBrokerSummary(rows, headerIdx);
  const identity = readStatementIdentity(rows, headerIdx);
  const current = round2(validated.reduce((s, h) => s + h.currentValue, 0));
  if (summary?.currentValue && Math.abs(summary.currentValue - current) > 1) {
    warnings.push(
      `Computed value ₹${current.toFixed(2)} differs from file total ₹${summary.currentValue.toFixed(2)}. ` +
        `This usually means the file contains rows outside the ${validated.length} parsed holdings.`,
    );
  }

  return {
    holdings: validated,
    meta: {
      broker: opts.broker,
      format: opts.format,
      sheetName,
      rowCount: validated.length,
      brokerSummary: summary,
      headers: rows[headerIdx].map((c) => norm(c)).filter(Boolean),
      mapping: opts.mapping,
      mappingSource: opts.mappingSource,
      autoMapped: opts.autoMapped,
      ...(identity.clientId ? { clientId: identity.clientId } : {}),
      ...(identity.asOfDate ? { asOfDate: identity.asOfDate } : {}),
      warnings,
    },
  };
}

/* --------------------------------------------------------------- Zerodha */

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

    const mapping: Partial<Record<ColumnKey, string>> = {
      symbol: norm(rows[headerIdx][cSymbol]),
      isin: norm(rows[headerIdx][cIsin]),
      qty: norm(rows[headerIdx][cQty]),
      avgPrice: norm(rows[headerIdx][cAvg]),
      ltp: norm(rows[headerIdx][cLtp]),
    };
    if (cSector !== undefined) mapping.sector = norm(rows[headerIdx][cSector]);

    return buildPortfolio({
      broker: "zerodha",
      format: "xlsx",
      sheetName,
      rows,
      headerIdx,
      columns: {
        symbol: cSymbol,
        isin: cIsin,
        sector: cSector,
        qty: cQty,
        avgPrice: cAvg,
        ltp: cLtp,
      },
      mapping,
      mappingSource: "zerodha",
      autoMapped: false,
      // The exact Zerodha path already checked ISIN above.
      allowMissingIsin: true,
    });
  }

  throw new Error(
    "Could not find a Zerodha holdings table. Expected the Equity sheet with " +
      '"Symbol", "ISIN", "Quantity Available", "Average Price" and "Previous Closing Price" columns.',
  );
}

/* --------------------------------------------------------------- universal */

export interface ParsePortfolioOptions {
  filename?: string;
  /** Sheet name to use. Defaults to the first sheet with a holdings header. */
  sheet?: string;
  /** Header-name overrides from the Confirm Columns bar. */
  mapping?: Partial<Record<ColumnKey, string>>;
}

function readWorkbook(buffer: ArrayBuffer | Buffer, format: FileFormat): XLSX.WorkBook {
  if (format === "csv") {
    const raw = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
    const text = new TextDecoder("utf-8").decode(raw).replace(/^\ufeff/, "");
    if (!text.trim()) throw new Error("The uploaded CSV is empty.");
    return XLSX.read(text, { type: "string", raw: true });
  }
  const data = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  try {
    return XLSX.read(data, { type: "array" });
  } catch {
    throw new Error("This file is not a readable .xlsx workbook. Export it again or send a CSV.");
  }
}

function detectFormat(buffer: ArrayBuffer | Buffer, filename?: string): FileFormat {
  if (filename && /\.csv$/i.test(filename)) return "csv";
  if (filename && /\.xlsx$/i.test(filename)) return "xlsx";
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  return bytes.length > 1 && bytes[0] === 0x50 && bytes[1] === 0x4b ? "xlsx" : "csv";
}

function columnsFromMapping(
  headers: unknown[],
  override: Partial<Record<ColumnKey, string>>,
): { columns: Partial<Record<ColumnKey, number>>; used: Partial<Record<ColumnKey, string>> } {
  const normalized = headers.map(normHeader);
  const columns: Partial<Record<ColumnKey, number>> = {};
  const used: Partial<Record<ColumnKey, string>> = {};
  for (const key of COLUMN_KEYS) {
    const wanted = override[key];
    if (!wanted) continue;
    const idx = normalized.indexOf(normHeader(wanted));
    if (idx >= 0) {
      columns[key] = idx;
      used[key] = norm(headers[idx]);
    }
  }
  return { columns, used };
}

/**
 * Universal entry point. Keeps the Zerodha fast path, then falls back to alias
 * matching and finally to a privacy-safe model inference.
 */
export async function parsePortfolioFile(
  buffer: ArrayBuffer | Buffer,
  opts: ParsePortfolioOptions = {},
): Promise<ParsedPortfolio> {
  const format = detectFormat(buffer, opts.filename);
  const isManual = opts.mapping && Object.keys(opts.mapping).length > 0;

  // Fast path: exact Zerodha layout, only when the user has not overridden it.
  if (!isManual && format === "xlsx") {
    try {
      return parseZerodhaFile(buffer);
    } catch {
      // Not a Zerodha export; continue to the universal path.
    }
  }

  const workbook = readWorkbook(buffer, format);
  const sheetNames = opts.sheet && workbook.SheetNames.includes(opts.sheet)
    ? [opts.sheet, ...workbook.SheetNames.filter((n) => n !== opts.sheet)]
    : workbook.SheetNames;

  let best: {
    sheetName: string;
    rows: unknown[][];
    headerIdx: number;
    columns: Partial<Record<ColumnKey, number>>;
    mapping: Partial<Record<ColumnKey, string>>;
    source: MappingSource;
    confidence?: number;
    reason?: string;
  } | null = null;

  for (const sheetName of sheetNames) {
    const rows = sheetToRows(workbook, sheetName);
    if (rows.length === 0) continue;

    const header =
      isManual && opts.mapping
        ? (() => {
            const guessed = findUniversalHeaderRow(rows);
            return guessed.index >= 0 ? guessed : { index: -1, hits: 0 };
          })()
        : findUniversalHeaderRow(rows);
    if (header.index === -1 || header.hits < 1) continue;

    const mapped = matchColumns(rows[header.index]);
    const columns: Partial<Record<ColumnKey, number>> = {};
    const mapping: Partial<Record<ColumnKey, string>> = {};
    for (const key of COLUMN_KEYS) {
      const hit = mapped[key];
      if (hit) {
        columns[key] = hit.index;
        mapping[key] = hit.header;
      }
    }

    let source: MappingSource = "alias";
    if (isManual && opts.mapping) {
      const override = columnsFromMapping(rows[header.index], opts.mapping);
      Object.assign(columns, override.columns);
      Object.assign(mapping, override.used);
      source = "manual";
    }

    const needsModel =
      !isManual &&
      (columns.symbol === undefined ||
        columns.qty === undefined ||
        !(
          (columns.avgPrice !== undefined && columns.ltp !== undefined) ||
          (columns.investedValue !== undefined && columns.currentValue !== undefined)
        ));

    let confidence: number | undefined;
    let reason: string | undefined;
    if (needsModel) {
      try {
        const inferred = await inferColumnsWithModel(rows, header.index);
        const taken = new Set(
          Object.values(columns).filter((v): v is number => typeof v === "number"),
        );
        for (const [key, idx] of Object.entries(inferred.mapping) as Array<[ColumnKey, number]>) {
          if (taken.has(idx)) continue;
          columns[key] = idx;
          taken.add(idx);
          mapping[key] = norm(rows[header.index][idx]);
        }
        source = "model";
        confidence = inferred.confidence;
        reason = inferred.reason;
      } catch {
        // Leave columns as-is; the assembly step will report what is missing.
      }
    }

    const candidate = { sheetName, rows, headerIdx: header.index, columns, mapping, source, confidence, reason };
    if (!best || Object.keys(candidate.columns).length > Object.keys(best.columns).length) best = candidate;
    if (candidate.columns.symbol !== undefined && candidate.columns.qty !== undefined) break;
  }

  if (!best) {
    throw new Error(
      "Could not find a holdings table in this file. Expected a header row with columns like " +
        "Symbol, Quantity, Average Price and Current Price (xlsx or csv).",
    );
  }

  const portfolio = buildPortfolio({
    broker: "generic",
    format,
    sheetName:
      format === "csv"
        ? (opts.filename ?? "CSV").split(/[\\/]/).pop() || "CSV"
        : best.sheetName,
    rows: best.rows,
    headerIdx: best.headerIdx,
    columns: best.columns,
    mapping: best.mapping,
    mappingSource: best.source,
    autoMapped: best.source !== "manual",
    allowMissingIsin: true,
  });

  if (best.source === "model") {
    portfolio.meta.warnings.push(
      `Columns were inferred by the model (confidence ${(best.confidence ?? 0).toFixed(2)}): ${
        (best.reason ?? "no reason given").replace(/\.+$/, "")
      }. Confirm the mapping before relying on the numbers.`,
    );
  }
  if (best.source === "alias") {
    portfolio.meta.warnings.push("Columns were auto-mapped from the header names. Confirm the mapping below.");
  }

  return portfolio;
}
