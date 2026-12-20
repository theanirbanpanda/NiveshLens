import * as XLSX from "xlsx";
import { z } from "zod";
import { callLLMWithFallback } from "./llm";
import {
  COLUMN_KEYS as HOLDING_COLUMN_KEYS,
  cleanCell,
  detectBroker,
  matchColumns,
  matchExtraColumns,
  normalizeHeader,
  type ColumnKey,
} from "./portfolioAdapters";
import {
  CANONICAL_PORTFOLIO_VERSION,
  CanonicalHoldingSchema,
  CanonicalHoldingsSchema,
  assertCanonicalPortfolio,
} from "./portfolioSchema";
import type {
  Broker,
  FileFormat,
  HoldingsFileMeta,
  MappingSource,
  ParsedHolding,
  ParsedPortfolio,
} from "./types";

/**
 * Portfolio importer.
 *
 * Every source file is only an adapter: the reader maps whatever columns the
 * broker prints into the canonical in-memory `ParsedPortfolio` shape
 * (`lib/portfolioSchema.ts`). All risk, tax, contagion and Ask logic runs on
 * that canonical document, never on raw broker rows. Nothing is persisted:
 * the document lives only in the request / browser workspace memory.
 *
 * Paths, in order:
 *   1. Exact Zerodha .xlsx fast path (unchanged contract for the sample and
 *      Phase 1 reconciliation).
 *   2. Universal path for .xlsx, .xls, .ods and .csv:
 *      a. scan every sheet/row for a holdings header above any junk/metadata;
 *      b. match logical columns through a broker-neutral alias dictionary
 *         (Zerodha, Groww, Dhan, INDmoney, Upstox, Angel One, generic);
 *      c. if required columns are still missing, send only the header row and
 *         value shapes of two sample rows (no cell contents, so no PII) to the
 *         model to infer column indexes;
 *      d. normalise every row (derive missing price/value, combine duplicate
 *         rows, skip bad/total rows with warnings) into the canonical template.
 */

export { BROKER_LABELS, COLUMN_KEYS, type ColumnKey } from "./portfolioAdapters";

const HoldingSchema = CanonicalHoldingSchema;
const HoldingsSchema = CanonicalHoldingsSchema;

const EPSILON = 1e-9;
const round2 = (n: number) => Math.round((n + Math.sign(n) * EPSILON) * 100) / 100;
const roundQty = (n: number) => Math.round((n + Math.sign(n) * EPSILON) * 1_000_000) / 1_000_000;

/* --------------------------------------------------------- cell normalising */

function norm(v: unknown): string {
  return cleanCell(v);
}

/**
 * Parses Indian/broker number formats: `₹1,23,456.50`, `(1,234.50)`,
 * `-1234`, `12.5%`, `1.2L`, `2.5 Cr`. Returns null for blanks or garbage so a
 * broken row can be skipped instead of turning into a fake zero.
 */
function parseNum(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = norm(v)
    .replace(/\u2212/g, "-")
    .replace(/[₹$]/g, "")
    .replace(/\b(?:rs\.?|inr)\b/gi, "")
    .replace(/,/g, "")
    .replace(/\s+/g, "");
  if (!s || /^[-–—]+$/.test(s) || /^(?:n\/?a|nil|null)$/i.test(s)) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith("%")) s = s.slice(0, -1);
  let multiplier = 1;
  const suffix = s.match(/(crore|cr|lakh|lac|l|k)$/i);
  if (suffix) {
    const token = suffix[1].toLowerCase();
    multiplier = token === "k" ? 1e3 : token === "l" || token.startsWith("l") ? 1e5 : 1e7;
    s = s.slice(0, -suffix[0].length);
  }
  if (!s || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s) * multiplier;
  if (!Number.isFinite(n)) return null;
  return negative ? -Math.abs(n) : n;
}

function num(v: unknown): number {
  return parseNum(v) ?? 0;
}

/** True when a cell is a finite numeric or a broker-formatted number. */
function looksNumeric(v: unknown): boolean {
  return parseNum(v) !== null;
}

function isSummaryLabel(raw: string): boolean {
  const s = raw.toLowerCase().replace(/[^a-z]+/g, " ").trim();
  if (!s) return false;
  return /(?:^|\s)(grand total|sub ?total|total|summary|closing balance|opening balance|net total)(?:\s|$)/.test(s);
}

function cleanSymbol(raw: string): string {
  let s = cleanCell(raw).replace(/^["'`]+|["'`]+$/g, "").trim().toUpperCase();
  s = s.replace(/^(?:NSE|BSE|NSECM|NSI|XNSE|XBOM|NSE_EQ|BSE_EQ)\s*[:|-]\s*/i, "");
  s = s.replace(/\.(NS|BO)$/i, "");
  return s.trim();
}

function isValidIsin(raw: string): boolean {
  return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(raw);
}

function withOptional<T extends Record<string, unknown>>(obj: T): T {
  for (const key of Object.keys(obj)) {
    if (obj[key] === undefined) delete obj[key];
  }
  return obj;
}

/* ------------------------------------------------------------ workbook rows */

function sheetToRows(workbook: XLSX.WorkBook, name: string): unknown[][] {
  const sheet = workbook.Sheets[name];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: "",
    blankrows: true,
  });
}

/** Raw-row column lookup used by the exact Zerodha path and banner readers. */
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

/* ------------------------------------------------------------- statement meta */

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

/**
 * Reads the key/value summary block printed above the table. Only rows ABOVE
 * the holdings header are considered, and the value cell must parse as a
 * number — otherwise the table header ("Unrealized P&L") would be mistaken
 * for a summary row.
 */
function readBrokerSummary(
  rows: unknown[][],
  headerIdx: number,
): HoldingsFileMeta["brokerSummary"] | undefined {
  const wanted: Array<[RegExp, keyof NonNullable<HoldingsFileMeta["brokerSummary"]>]> = [
    [/^invested(?:\s+value|\s+amount)?$/i, "invested"],
    [/^present value|^current value|^market value/i, "currentValue"],
    [/^unrealized p&l$|^unrealised p&l$|^unrealized pnl$|^unrealised pnl$/i, "pnl"],
    [/^unrealized p&l pct|^unrealised p&l pct|^unrealized pnl pct/i, "pnlPct"],
  ];
  const out: NonNullable<HoldingsFileMeta["brokerSummary"]> = {};
  let found = false;

  for (const row of rows.slice(0, Math.max(headerIdx, 0))) {
    for (let i = 0; i < row.length; i++) {
      const label = norm(row[i]).replace(/\.$/, "");
      if (!label) continue;
      for (const [re, key] of wanted) {
        if (!re.test(label)) continue;
        const parsed = parseNum(row[i + 1]);
        if (parsed === null) continue;
        out[key] = parsed;
        found = true;
      }
    }
  }
  return found ? out : undefined;
}

/* ------------------------------------------------------- header detection */

interface HeaderCandidate {
  headerIdx: number;
  dataStartIdx: number;
  headers: string[];
  columns: Partial<Record<ColumnKey, number>>;
  mapping: Partial<Record<ColumnKey, string>>;
  score: number;
}

function columnsFromHeaders(headers: unknown[]): {
  columns: Partial<Record<ColumnKey, number>>;
  mapping: Partial<Record<ColumnKey, string>>;
} {
  const matched = matchColumns(headers);
  const columns: Partial<Record<ColumnKey, number>> = {};
  const mapping: Partial<Record<ColumnKey, string>> = {};
  for (const key of HOLDING_COLUMN_KEYS) {
    const hit = matched[key];
    if (!hit) continue;
    columns[key] = hit.index;
    mapping[key] = hit.header;
  }
  return { columns, mapping };
}

function hasCoreColumns(columns: Partial<Record<ColumnKey, number>>): boolean {
  const hasId = columns.symbol !== undefined || columns.isin !== undefined;
  const hasCost = columns.avgPrice !== undefined || columns.investedValue !== undefined;
  const canGetQty =
    columns.qty !== undefined ||
    (columns.avgPrice !== undefined && columns.investedValue !== undefined) ||
    (columns.ltp !== undefined && columns.currentValue !== undefined);
  return hasId && hasCost && canGetQty;
}

function numericRowsAhead(rows: unknown[][], dataStartIdx: number): number {
  let maxNumeric = 0;
  for (let r = dataStartIdx; r < Math.min(rows.length, dataStartIdx + 6); r++) {
    const row = rows[r] ?? [];
    const cells = row.map(cleanCell).filter(Boolean);
    if (cells.length === 0) continue;
    const numeric = cells.filter(looksNumeric).length;
    maxNumeric = Math.max(maxNumeric, numeric);
  }
  return maxNumeric;
}

function evaluateHeaderRow(
  rows: unknown[][],
  headerIdx: number,
  dataStartIdx: number,
  headers: string[],
): HeaderCandidate | null {
  const cells = headers.map(cleanCell);
  const nonEmpty = cells.filter(Boolean);
  if (nonEmpty.length < 2) return null;
  const numericCells = nonEmpty.filter(looksNumeric).length;
  if (numericCells > Math.floor(nonEmpty.length / 2)) return null;

  const { columns, mapping } = columnsFromHeaders(headers);
  if (!hasCoreColumns(columns)) return null;

  let numericNext = numericRowsAhead(rows, dataStartIdx);
  // A total-only/empty trailing row should not disqualify a header; if the
  // next row is blank but a later row has data, numericRowsAhead covers it.
  if (numericNext === 0 && rows.length > dataStartIdx) {
    return null;
  }
  numericNext = Math.max(1, numericNext);

  let score = 0;
  score += columns.symbol !== undefined ? 12 : columns.isin !== undefined ? 8 : 0;
  score += columns.qty !== undefined ? 10 : 0;
  score += columns.avgPrice !== undefined ? 8 : 0;
  score += columns.ltp !== undefined ? 8 : 0;
  score += columns.investedValue !== undefined ? 5 : 0;
  score += columns.currentValue !== undefined ? 5 : 0;
  score += columns.isin !== undefined ? 3 : 0;
  score += columns.sector !== undefined ? 2 : 0;
  score += Math.min(numericNext, 5);

  return { headerIdx, dataStartIdx, headers: cells, columns, mapping, score };
}

function combineHeaderRows(top: unknown[], bottom: unknown[]): string[] {
  const width = Math.max(top.length, bottom.length);
  return Array.from({ length: width }, (_, c) => {
    const a = cleanCell(top[c]);
    const b = cleanCell(bottom[c]);
    if (a && b && normalizeHeader(a) !== normalizeHeader(b)) return `${a} ${b}`;
    return a || b;
  });
}

function findHeaderCandidate(rows: unknown[][]): HeaderCandidate | null {
  let best: HeaderCandidate | null = null;
  const limit = Math.min(rows.length - 1, 100);

  for (let i = 0; i < limit; i++) {
    const singleHeaders = (rows[i] ?? []).map(cleanCell);
    if (singleHeaders.filter(Boolean).length >= 2) {
      const single = evaluateHeaderRow(rows, i, i + 1, singleHeaders);
      if (single && (!best || single.score > best.score)) best = single;
    }

    // Two-row grouped headers (a merged top label over sub-column labels).
    // Only merge when the bottom row alone is not already a complete header,
    // so a metadata line directly above a normal header is never merged in.
    if (i + 2 < rows.length) {
      const bottom = (rows[i + 1] ?? []).map(cleanCell);
      const bottomNonEmpty = bottom.filter(Boolean);
      const bottomNumeric = bottomNonEmpty.filter(looksNumeric).length;
      const afterHasNumeric = (rows[i + 2] ?? []).some((c) => looksNumeric(c));
      const bottomAlone = evaluateHeaderRow(rows, i + 1, i + 2, bottom);
      if (bottomNonEmpty.length >= 2 && bottomNumeric === 0 && afterHasNumeric && !bottomAlone) {
        const combined = combineHeaderRows(rows[i] ?? [], rows[i + 1] ?? []);
        const combo = evaluateHeaderRow(rows, i, i + 2, combined);
        if (combo && (!best || combo.score > best.score)) best = combo;
      }
    }
  }

  return best;
}

/**
 * Header shape fallback for wholly unknown vocabulary ("Instrument Name",
 * "Units Held"...). The model then resolves the meaning from header text and
 * the value shapes of two sample rows.
 */
function findShapeHeaderRow(rows: unknown[][]): { index: number } {
  let shapeBest = { index: -1, score: 0 };
  for (let i = 0; i < Math.min(rows.length - 1, 60); i++) {
    const cells = (rows[i] ?? []).map(cleanCell).filter(Boolean);
    if (cells.length < 3) continue;
    const textCells = cells.filter((c) => !looksNumeric(c)).length;
    if (textCells < 2) continue;
    const nextCells = (rows[i + 1] ?? []).map(cleanCell).filter(Boolean);
    if (nextCells.length < 2) continue;
    const numericNext = nextCells.filter(looksNumeric).length;
    if (numericNext === 0) continue;
    const score = textCells * 10 + Math.min(numericNext, 5);
    if (score > shapeBest.score) shapeBest = { index: i, score };
  }
  return { index: shapeBest.index };
}

/* ------------------------------------------------ model column inference */

const ColumnMapSchema = z.object({
  symbol: z.number().int().min(0).max(500),
  qty: z.number().int().min(0).max(500).nullable(),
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
 * Privacy-safe sample: the header row verbatim, then two data rows reduced to
 * cell shape only. No names, IDs, emails or amounts leave the server.
 */
function shapeRows(rows: unknown[][], dataStartIdx: number, headers: string[]): string[][] {
  const sampleRows: unknown[][] = [];
  for (let r = dataStartIdx; r < rows.length && sampleRows.length < 2; r++) {
    const row = rows[r] ?? [];
    if (row.some((c) => cleanCell(c) !== "")) sampleRows.push(row);
  }
  return sampleRows.map((row) =>
    headers.map((_, i) => {
      const v = row[i];
      if (v === null || v === undefined || norm(v) === "") return "empty";
      if (typeof v === "number") return Number.isInteger(v) ? "integer" : "decimal";
      const s = norm(v);
      if (/^[₹$]?[\d,.]+%?$/.test(s)) return "numeric-text";
      return `text(${Math.min(s.length, 40)})`;
    }),
  );
}

async function inferColumnsWithModel(
  rows: unknown[][],
  dataStartIdx: number,
  headers: string[],
): Promise<{
  mapping: Partial<Record<ColumnKey, number>>;
  confidence: number;
  reason: string;
  provider: string;
}> {
  const header = headers.map((h) => h.slice(0, 60));
  const shapes = shapeRows(rows, dataStartIdx, header);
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
  broker: Broker;
  format: FileFormat;
  sheetName: string;
  rows: unknown[][];
  headerIdx: number;
  dataStartIdx: number;
  headers: string[];
  columns: Partial<Record<ColumnKey, number>>;
  mapping: Partial<Record<ColumnKey, string>>;
  mappingSource: MappingSource;
  autoMapped: boolean;
}

function buildPortfolio(opts: BuildOptions): ParsedPortfolio {
  const { rows, headerIdx, dataStartIdx, columns, sheetName } = opts;
  const warnings: string[] = [];

  const cSymbol = columns.symbol;
  const cIsin = columns.isin;
  const cQty = columns.qty;
  const cAvg = columns.avgPrice;
  const cLtp = columns.ltp;
  const cInvested = columns.investedValue;
  const cCurrent = columns.currentValue;
  const cSector = columns.sector;

  const coreFields = [cSymbol, cIsin, cQty, cAvg, cLtp, cInvested, cCurrent, cSector].filter(
    (v): v is number => v !== undefined,
  );
  if (cSymbol === undefined && cIsin === undefined) {
    throw new Error(
      `Could not identify a symbol/company column in "${sheetName}". ` +
        `Detected headers: ${opts.headers.filter(Boolean).slice(0, 12).join(", ") || "(none)"}.`,
    );
  }
  if (cAvg === undefined && cInvested === undefined) {
    throw new Error(
      `Could not identify a cost/average-price column in "${sheetName}". ` +
        `Add an Average Price or Invested Value column and try again.`,
    );
  }
  if (
    cQty === undefined &&
    !(cAvg !== undefined && cInvested !== undefined) &&
    !(cLtp !== undefined && cCurrent !== undefined)
  ) {
    throw new Error(`Could not identify a quantity column in "${sheetName}".`);
  }

  const extras = matchExtraColumns(opts.headers);
  const cQtyLong = extras.qtyLongTerm;
  const cReportedPnl = extras.reportedPnl;

  const bySymbol = new Map<string, ParsedHolding>();
  const duplicateSymbols = new Set<string>();
  const skipReasons: string[] = [];
  let skipped = 0;
  let missingCurrentWarned = false;
  let derivedQtyWarned = false;

  const skip = (rowIdx: number, reason: string) => {
    skipped++;
    if (skipReasons.length < 4) skipReasons.push(`row ${rowIdx + 1}: ${reason}`);
  };

  const headerLabels = opts.headers.map(cleanCell);
  const sectorHeader = cSector !== undefined ? normalizeHeader(headerLabels[cSector]) : "";
  const sectorIsInstrumentType = /(?:instrument|asset)\s*type|asset\s*class|category|segment/.test(sectorHeader);

  for (let r = dataStartIdx; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (!row.some((c) => cleanCell(c) !== "")) continue;

    const rawSymbol = cSymbol !== undefined ? cleanCell(row[cSymbol]) : "";
    const rawIsin = cIsin !== undefined ? cleanCell(row[cIsin]).toUpperCase().replace(/\s+/g, "") : "";
    const symbol = cleanSymbol(rawSymbol || rawIsin);
    if (!symbol) {
      // Ignore text-only banners/notes silently; flag a row that has numbers
      // but no usable symbol.
      if (row.filter((c) => cleanCell(c) !== "").length >= 3 && row.some((c) => looksNumeric(c))) {
        skip(r, "missing symbol/company name");
      }
      continue;
    }
    if (isSummaryLabel(symbol)) continue;

    const hasAnyNumber = row.some((c) => looksNumeric(c));
    if (!hasAnyNumber) continue;

    let qty = cQty !== undefined ? parseNum(row[cQty]) : null;
    let avgPrice = cAvg !== undefined ? parseNum(row[cAvg]) : null;
    let ltp = cLtp !== undefined ? parseNum(row[cLtp]) : null;
    let investedValue = cInvested !== undefined ? parseNum(row[cInvested]) : null;
    let currentValue = cCurrent !== undefined ? parseNum(row[cCurrent]) : null;

    if (avgPrice !== null && avgPrice < 0) avgPrice = null;
    if (ltp !== null && ltp < 0) ltp = null;
    if (investedValue !== null && investedValue < 0) investedValue = null;
    if (currentValue !== null && currentValue < 0) currentValue = null;

    const rawQtyText = cQty !== undefined ? cleanCell(row[cQty]) : "";
    if (cQty !== undefined && qty !== null && qty <= 0) continue; // explicitly closed/sold row

    if (qty === null || qty <= 0) {
      const before = qty;
      if (avgPrice !== null && avgPrice > 0 && investedValue !== null && investedValue > 0) {
        qty = investedValue / avgPrice;
      } else if (ltp !== null && ltp > 0 && currentValue !== null && currentValue > 0) {
        qty = currentValue / ltp;
      }
      if (qty !== null && qty > 0) {
        if (!derivedQtyWarned) {
          derivedQtyWarned = true;
          warnings.push("Quantity was derived from value ÷ price for rows where the quantity cell was blank.");
        }
      } else {
        if (rawQtyText && before === null) skip(r, `invalid quantity "${rawQtyText.slice(0, 20)}"`);
        else if (before !== null && before < 0) skip(r, "non-positive quantity");
        continue;
      }
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      skip(r, "non-positive quantity");
      continue;
    }

    // Cost basis: derive the missing side from qty × price.
    if (avgPrice !== null && investedValue === null) investedValue = qty * avgPrice;
    if (investedValue !== null && avgPrice === null) avgPrice = investedValue / qty;
    if (investedValue === 0 && avgPrice !== null && avgPrice > 0) investedValue = qty * avgPrice;
    if (avgPrice === 0 && investedValue !== null && investedValue > 0) avgPrice = investedValue / qty;
    if (avgPrice === null || investedValue === null || !Number.isFinite(avgPrice) || !Number.isFinite(investedValue)) {
      skip(r, "missing cost basis");
      continue;
    }

    // Current side: derive from current value/price; if the broker file carries
    // only a cost column, fall back to cost and let live/EOD repricing replace it.
    if (ltp !== null && currentValue === null) currentValue = qty * ltp;
    if (currentValue !== null && ltp === null) ltp = currentValue / qty;
    if (currentValue === 0 && ltp !== null && ltp > 0) currentValue = qty * ltp;
    if (ltp === 0 && currentValue !== null && currentValue > 0) ltp = currentValue / qty;
    if (ltp === null || currentValue === null || !Number.isFinite(ltp) || !Number.isFinite(currentValue)) {
      ltp = avgPrice;
      currentValue = investedValue;
      if (!missingCurrentWarned) {
        missingCurrentWarned = true;
        warnings.push(
          "No current price/value column found; cost basis is shown until a live or end-of-day quote is applied.",
        );
      }
    }

    const roundedInvested = round2(investedValue);
    const roundedCurrent = round2(currentValue);
    const roundedAvg = round2(avgPrice);
    const roundedLtp = round2(ltp);
    const pnl = round2(roundedCurrent - roundedInvested);
    const pnlPct = roundedInvested > 0 ? round2((pnl / roundedInvested) * 100) : 0;

    const rawSector = cSector !== undefined ? cleanCell(row[cSector]) : "";
    const sectorText = /^(?:-|—|–|na|n\/a|nil)$/i.test(rawSector) ? "" : rawSector;
    const sector = sectorIsInstrumentType
      ? /etf|exchange traded/i.test(sectorText)
        ? "ETF"
        : "UNCLASSIFIED"
      : (sectorText || "UNCLASSIFIED").toUpperCase();
    const isin = isValidIsin(rawIsin) ? rawIsin : "";
    const isEtf = sector === "ETF" || /ETF|BEES/i.test(sector) || /ETF|BEES/i.test(symbol);

    const qtyLongTermRaw = cQtyLong !== undefined ? parseNum(row[cQtyLong]) : null;
    const reportedPnlRaw = cReportedPnl !== undefined ? parseNum(row[cReportedPnl]) : null;

    const baseCandidate: Record<string, unknown> = {
      symbol,
      isin,
      sector,
      qty: roundQty(qty),
      avgPrice: roundedAvg,
      ltp: roundedLtp,
      investedValue: roundedInvested,
      currentValue: roundedCurrent,
      pnl,
      pnlPct,
      isEtf,
      ...(qtyLongTermRaw !== null ? { qtyLongTerm: Math.max(0, qtyLongTermRaw) } : {}),
      ...(reportedPnlRaw !== null ? { reportedPnl: reportedPnlRaw } : {}),
    };
    const parsedRow = HoldingSchema.safeParse(baseCandidate);
    if (!parsedRow.success) {
      skip(r, parsedRow.error.issues[0]?.message ?? "invalid holding values");
      continue;
    }

    const existing = bySymbol.get(symbol);
    if (existing) {
      const combinedQty = roundQty(existing.qty + parsedRow.data.qty);
      const combinedInvested = round2(existing.investedValue + parsedRow.data.investedValue);
      const combinedCurrent = round2(existing.currentValue + parsedRow.data.currentValue);
      const combinedPnl = round2(combinedCurrent - combinedInvested);
      const merged = withOptional({
        symbol,
        isin: existing.isin || parsedRow.data.isin,
        sector: existing.sector === "UNCLASSIFIED" ? parsedRow.data.sector : existing.sector,
        qty: combinedQty,
        avgPrice: combinedQty > 0 ? round2(combinedInvested / combinedQty) : 0,
        ltp: combinedQty > 0 ? round2(combinedCurrent / combinedQty) : 0,
        investedValue: combinedInvested,
        currentValue: combinedCurrent,
        pnl: combinedPnl,
        pnlPct: combinedInvested > 0 ? round2((combinedPnl / combinedInvested) * 100) : 0,
        isEtf: existing.isEtf || parsedRow.data.isEtf,
        qtyLongTerm: cQtyLong !== undefined ? (existing.qtyLongTerm ?? 0) + (parsedRow.data.qtyLongTerm ?? 0) : undefined,
        reportedPnl: cReportedPnl !== undefined ? (existing.reportedPnl ?? 0) + (parsedRow.data.reportedPnl ?? 0) : undefined,
      });
      const mergedCheck = HoldingSchema.safeParse(merged);
      if (mergedCheck.success) {
        bySymbol.set(symbol, mergedCheck.data);
        duplicateSymbols.add(symbol);
      } else {
        skip(r, "duplicate row produced invalid totals");
      }
      continue;
    }

    bySymbol.set(symbol, parsedRow.data);
  }

  if (bySymbol.size === 0) {
    const detail = skipReasons.length > 0 ? ` ${skipReasons.join("; ")}.` : "";
    throw new Error(`"${sheetName}" looked like a holdings table but had no usable holding rows.${detail}`);
  }

  if (skipped > 0) {
    warnings.push(
      `Skipped ${skipped} unusable row${skipped === 1 ? "" : "s"} (${skipReasons.join("; ")}${
        skipped > skipReasons.length ? "; …" : ""
      }).`,
    );
  }
  if (duplicateSymbols.size > 0) {
    const names = [...duplicateSymbols].slice(0, 5).join(", ");
    warnings.push(
      `Combined duplicate rows for ${duplicateSymbols.size} symbol${duplicateSymbols.size === 1 ? "" : "s"} (${names}${
        duplicateSymbols.size > 5 ? ", …" : ""
      }).`,
    );
  }

  const validated = HoldingsSchema.parse([...bySymbol.values()]);
  const summary = readBrokerSummary(rows, headerIdx);
  const identity = readStatementIdentity(rows, headerIdx);
  const current = round2(validated.reduce((s, h) => s + h.currentValue, 0));
  if (summary?.currentValue && Math.abs(summary.currentValue - current) > 1) {
    warnings.push(
      `Computed value ₹${current.toFixed(2)} differs from file total ₹${summary.currentValue.toFixed(2)}. ` +
        `This usually means the file contains rows outside the ${validated.length} parsed holdings.`,
    );
  }

  const portfolio: ParsedPortfolio = {
    schemaVersion: CANONICAL_PORTFOLIO_VERSION,
    holdings: validated,
    meta: {
      broker: opts.broker,
      format: opts.format,
      sheetName,
      rowCount: validated.length,
      brokerSummary: summary,
      headers: headerLabels.filter(Boolean),
      mapping: opts.mapping,
      mappingSource: opts.mappingSource,
      autoMapped: opts.autoMapped,
      ...(identity.clientId ? { clientId: identity.clientId } : {}),
      ...(identity.asOfDate ? { asOfDate: identity.asOfDate } : {}),
      warnings,
    },
  };
  return portfolio;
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
    const headerIdx = rows.findIndex((row, i) => {
      if (i > 80) return false;
      const cells = (row ?? []).map((c) => norm(c).toLowerCase());
      return cells.includes("symbol") && cells.includes("isin");
    });
    if (headerIdx === -1) continue;

    const headerLabels = (rows[headerIdx] ?? []).map(cleanCell);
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
      symbol: headerLabels[cSymbol],
      isin: headerLabels[cIsin],
      qty: headerLabels[cQty],
      avgPrice: headerLabels[cAvg],
      ltp: headerLabels[cLtp],
    };
    if (cSector !== undefined) mapping.sector = headerLabels[cSector];

    const portfolio = buildPortfolio({
      broker: "zerodha",
      format: "xlsx",
      sheetName,
      rows,
      headerIdx,
      dataStartIdx: headerIdx + 1,
      headers: headerLabels,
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
    });
    if (warnings.length > 0) portfolio.meta.warnings.unshift(...warnings);
    return portfolio;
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

function detectFormat(buffer: ArrayBuffer | Buffer, filename?: string): FileFormat {
  const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  const ext = filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const isZip =
    bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && [0x03, 0x05, 0x07].includes(bytes[2]);
  if (isZip) return ext === "ods" ? "ods" : "xlsx";
  const isOle =
    bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  if (isOle) return "xls";
  if (ext === "csv") return "csv";
  if (ext === "xlsx" || ext === "xls" || ext === "ods") {
    // A text file with an Excel extension is treated as CSV rather than failing.
    const sample = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 512));
    return sample.includes("\u0000") ? ext : "csv";
  }
  return "csv";
}

function detectDelimiter(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? "";
  const counts: Array<[string, number]> = [[",", 0], ["\t", 0], [";", 0], ["|", 0]];
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    const hit = counts.find(([d]) => d === ch);
    if (hit) hit[1]++;
  }
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

function readWorkbook(buffer: ArrayBuffer | Buffer, format: FileFormat): XLSX.WorkBook {
  if (format === "csv") {
    const bytes = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
    const text = new TextDecoder("utf-8").decode(bytes).replace(/^\ufeff/, "");
    if (!text.trim()) throw new Error("The uploaded CSV is empty.");
    try {
      return XLSX.read(text, { type: "string", raw: true, FS: detectDelimiter(text) });
    } catch {
      throw new Error("This CSV could not be read. Export it again as UTF-8 CSV and retry.");
    }
  }
  const data = buffer instanceof ArrayBuffer ? new Uint8Array(buffer) : buffer;
  try {
    return XLSX.read(data, { type: "array" });
  } catch {
    // Wrong extension on a plain text file (e.g. CSV renamed .xlsx) still works.
    const sample = new TextDecoder("utf-8", { fatal: false }).decode(data.slice(0, 512));
    if (!sample.includes("\u0000")) {
      const text = new TextDecoder("utf-8").decode(data).replace(/^\ufeff/, "");
      if (text.trim()) {
        return XLSX.read(text, { type: "string", raw: true, FS: detectDelimiter(text) });
      }
    }
    throw new Error(
      "This file is not a readable workbook. Export it again as .xlsx, .xls, .ods or .csv and retry.",
    );
  }
}

function sheetPriority(name: string, requested?: string): number {
  if (requested && name === requested) return 1000;
  if (/mutual|fund|\bmf\b|\bsip\b/i.test(name)) return -500;
  if (/transaction|order|ledger|tax|\bpnl\b|summary|gtt|charge/i.test(name)) return -300;
  if (/equity|holding|demat|stock|portfolio|combined/i.test(name)) return 100;
  return 0;
}

function columnsFromMapping(
  headers: unknown[],
  override: Partial<Record<ColumnKey, string>>,
): { columns: Partial<Record<ColumnKey, number>>; used: Partial<Record<ColumnKey, string>> } {
  const normalized = headers.map(normalizeHeader);
  const columns: Partial<Record<ColumnKey, number>> = {};
  const used: Partial<Record<ColumnKey, string>> = {};
  for (const key of HOLDING_COLUMN_KEYS) {
    const wanted = override[key];
    if (!wanted) continue;
    const idx = normalized.indexOf(normalizeHeader(wanted));
    if (idx >= 0) {
      columns[key] = idx;
      used[key] = cleanCell(headers[idx]);
    }
  }
  return { columns, used };
}

interface UniversalCandidate {
  sheetName: string;
  rows: unknown[][];
  headerIdx: number;
  dataStartIdx: number;
  headers: string[];
  columns: Partial<Record<ColumnKey, number>>;
  mapping: Partial<Record<ColumnKey, string>>;
  score: number;
  sheetPriority: number;
}

/**
 * Universal entry point. Keeps the Zerodha fast path, then maps any broker's
 * xlsx/xls/ods/csv export into the canonical portfolio template.
 */
export async function parsePortfolioFile(
  buffer: ArrayBuffer | Buffer,
  opts: ParsePortfolioOptions = {},
): Promise<ParsedPortfolio> {
  const format = detectFormat(buffer, opts.filename);
  const isManual = Boolean(opts.mapping && Object.keys(opts.mapping).length > 0);

  // Fast path: exact Zerodha layout, only when the user has not overridden it.
  if (!isManual && format === "xlsx") {
    try {
      return parseZerodhaFile(buffer);
    } catch {
      // Not a Zerodha export; continue to the universal path.
    }
  }

  const workbook = readWorkbook(buffer, format);
  if (workbook.SheetNames.length === 0) {
    throw new Error("The file contains no readable sheets.");
  }

  const sheetNames = workbook.SheetNames.map((name) => ({
    name,
    priority: sheetPriority(name, opts.sheet),
  }))
    .sort((a, b) => b.priority - a.priority)
    .map((s) => s.name);

  const candidates: UniversalCandidate[] = [];
  for (const sheetName of sheetNames) {
    const rows = sheetToRows(workbook, sheetName);
    if (rows.length < 2) continue;

    const found = findHeaderCandidate(rows);
    if (found) {
      candidates.push({
        sheetName,
        rows,
        headerIdx: found.headerIdx,
        dataStartIdx: found.dataStartIdx,
        headers: found.headers,
        columns: found.columns,
        mapping: found.mapping,
        score: found.score,
        sheetPriority: sheetPriority(sheetName, opts.sheet),
      });
      continue;
    }

    const shape = findShapeHeaderRow(rows);
    if (shape.index >= 0) {
      const headers = (rows[shape.index] ?? []).map(cleanCell);
      candidates.push({
        sheetName,
        rows,
        headerIdx: shape.index,
        dataStartIdx: shape.index + 1,
        headers,
        columns: {},
        mapping: {},
        score: 1,
        sheetPriority: sheetPriority(sheetName, opts.sheet),
      });
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      "Could not find a holdings table in this file. Upload a broker holdings export " +
        "(.xlsx, .xls, .ods or .csv) with columns like Stock Name/Symbol, Quantity and Average Price.",
    );
  }

  candidates.sort((a, b) => b.sheetPriority + b.score - (a.sheetPriority + a.score));
  const best = candidates[0];

  let columns = { ...best.columns };
  let mapping = { ...best.mapping };
  let source: MappingSource = "alias";
  let confidence: number | undefined;
  let reason: string | undefined;

  if (isManual && opts.mapping) {
    const override = columnsFromMapping(best.headers, opts.mapping);
    columns = override.columns;
    mapping = override.used;
    source = "manual";
  } else {
    const missingCurrent = columns.ltp === undefined && columns.currentValue === undefined;
    // Model inference is only needed when the aliases cannot supply the core
    // shape (symbol, cost and quantity/derived quantity) or any current-price
    // column at all.
    if (!hasCoreColumns(columns) || missingCurrent) try {
      const inferred = await inferColumnsWithModel(best.rows, best.dataStartIdx, best.headers);
      const taken = new Set(Object.values(columns).filter((v): v is number => typeof v === "number"));
      let contributed = false;
      for (const [key, idx] of Object.entries(inferred.mapping) as Array<[ColumnKey, number]>) {
        if (taken.has(idx)) continue;
        columns[key] = idx;
        taken.add(idx);
        mapping[key] = cleanCell(best.headers[idx] ?? "");
        contributed = true;
      }
      if (contributed) {
        source = "model";
        confidence = inferred.confidence;
        reason = inferred.reason;
      }
    } catch {
      // Leave columns as-is; buildPortfolio reports exactly what is missing.
    }
  }

  const detected = detectBroker(best.headers, { filename: opts.filename, sheetName: best.sheetName });
  const broker = detected.broker;
  if (source === "alias" && broker !== "generic") source = "broker";
  const hasCurrentColumns = columns.ltp !== undefined || columns.currentValue !== undefined;
  const autoMapped = (source === "alias" || source === "model") && hasCurrentColumns;

  const displaySheet =
    format === "csv"
      ? opts.filename?.split(/[\\/]/).pop() || "CSV"
      : best.sheetName;

  const portfolio = buildPortfolio({
    broker,
    format,
    sheetName: displaySheet,
    rows: best.rows,
    headerIdx: best.headerIdx,
    dataStartIdx: best.dataStartIdx,
    headers: best.headers,
    columns,
    mapping,
    mappingSource: source,
    autoMapped,
  });

  if (source === "model") {
    portfolio.meta.warnings.push(
      `Columns were inferred by the model (confidence ${(confidence ?? 0).toFixed(2)}): ${
        (reason ?? "no reason given").replace(/\.+$/, "")
      }. Confirm the mapping before relying on the numbers.`,
    );
  } else if (source === "alias") {
    portfolio.meta.warnings.push("Columns were auto-mapped from the header names. Confirm the mapping below.");
  }

  assertCanonicalPortfolio(portfolio);
  return portfolio;
}

