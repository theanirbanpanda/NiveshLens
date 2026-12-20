import type { Broker, HoldingColumnKey } from "./types";

export type ColumnKey = HoldingColumnKey;

/**
 * Broker import adapters.
 *
 * Columns are matched semantically, not by fixed position, so a Zerodha CSV,
 * Groww export, Dhan workbook, INDmoney sheet or an unfamiliar generic file
 * all fill the same canonical portfolio template. Profiles only label the
 * detected broker and tune detection; the alias dictionary is shared.
 */

export const COLUMN_KEYS: readonly HoldingColumnKey[] = [
  "symbol",
  "isin",
  "sector",
  "qty",
  "avgPrice",
  "ltp",
  "investedValue",
  "currentValue",
] as const;

export const BROKER_LABELS: Record<Broker, string> = {
  zerodha: "Zerodha",
  groww: "Groww",
  dhan: "Dhan",
  indmoney: "INDmoney",
  upstox: "Upstox",
  angelone: "Angel One",
  generic: "Generic broker export",
};

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&#38;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

export function cleanCell(v: unknown): string {
  let s = String(v ?? "").replace(/\u00a0/g, " ");
  if (s.includes("&")) {
    s = s.replace(/&(?:amp|#38|lt|gt|quot|#39|apos|nbsp);/gi, (m) => ENTITIES[m.toLowerCase()] ?? m);
  }
  return s.replace(/\s+/g, " ").trim();
}

/** Normalises a header label for alias matching ("Avg. Price" -> "avg price"). */
export function normalizeHeader(v: unknown): string {
  return cleanCell(v)
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Aliases are tried in order. Symbol aliases put ticker-like headers ahead of
 * descriptive names so a file carrying both "Stock Name" and "Symbol" uses the
 * symbol for the canonical key (the full name still resolves by ISIN if needed).
 */
export const HEADER_ALIASES: Record<HoldingColumnKey, readonly string[]> = {
  symbol: [
    "symbol",
    "trading symbol",
    "nse symbol",
    "bse symbol",
    "stock symbol",
    "ticker",
    "ticker symbol",
    "scrip",
    "scrip name",
    "scrip code",
    "stock",
    "stock name",
    "company",
    "company name",
    "security",
    "security name",
    "security symbol",
    "instrument",
    "instrument name",
    "name of the company",
    "name",
  ],
  isin: ["isin", "isin code", "isin no", "isin number"],
  sector: [
    "sector",
    "industry",
    "sector name",
    "industry name",
    "segment",
    "asset class",
    "instrument type",
    "asset type",
    "category",
    "group",
  ],
  qty: [
    "quantity available",
    "quantity",
    "qty",
    "qty available",
    "available qty",
    "available quantity",
    "total qty",
    "total quantity",
    "holding quantity",
    "holding qty",
    "net quantity",
    "net qty",
    "quantity held",
    "balance quantity",
    "shares",
    "units",
    "no of shares",
  ],
  avgPrice: [
    "average price",
    "avg price",
    "avg cost price",
    "average cost price",
    "average cost",
    "avg cost",
    "avg buy price",
    "average buy price",
    "buy average",
    "buy avg price",
    "buy avg",
    "buy price",
    "purchase price",
    "cost price",
    "cost basis",
    "average price per share",
    "avg price per share",
    "investment price",
    "cost",
  ],
  ltp: [
    "ltp",
    "last traded price",
    "last price",
    "current price",
    "current market price",
    "market price",
    "closing price",
    "previous closing price",
    "cmp",
    "current rate",
    "price",
    "rate",
  ],
  investedValue: [
    "invested value",
    "invested amount",
    "invested",
    "amount invested",
    "investment value",
    "investment",
    "total invested",
    "total investment",
    "cost value",
    "total cost",
    "total cost value",
    "buy value",
    "purchase value",
    "book value",
  ],
  currentValue: [
    "current value",
    "present value",
    "market value",
    "current market value",
    "total value",
    "current amount",
    "current worth",
    "market worth",
    "value",
    "valuation",
  ],
};

/** Extra broker columns that are not required but feed the tax estimate. */
export const EXTRA_COLUMN_ALIASES = {
  qtyLongTerm: ["quantity long term", "qty long term", "long term quantity", "long term qty", "lt qty"],
  reportedPnl: [
    "unrealized p l",
    "unrealised p l",
    "unrealized pnl",
    "unrealised pnl",
    "unrealized profit loss",
    "unrealised profit loss",
    "total pnl",
    "total p l",
  ],
} as const;

export interface ColumnMatch {
  index: number;
  header: string;
}

const has = (h: string, terms: readonly string[]) => terms.some((t) => h.includes(t));

/** Matches logical holding columns against a header row. */
export function matchColumns(headers: unknown[]): Partial<Record<HoldingColumnKey, ColumnMatch>> {
  const normalized = headers.map(normalizeHeader);
  const used = new Set<number>();
  const out: Partial<Record<HoldingColumnKey, ColumnMatch>> = {};

  const claim = (key: HoldingColumnKey, index: number) => {
    if (index < 0 || index >= headers.length || used.has(index)) return;
    out[key] = { index, header: cleanCell(headers[index]) };
    used.add(index);
  };

  // 1. Exact alias match, respecting alias priority.
  for (const key of COLUMN_KEYS) {
    for (const alias of HEADER_ALIASES[key]) {
      const wanted = normalizeHeader(alias);
      const idx = normalized.findIndex((h, i) => h === wanted && !used.has(i));
      if (idx >= 0) {
        claim(key, idx);
        break;
      }
    }
  }

  // 2. Guarded substring fallback for unusual broker wording.
  for (const key of COLUMN_KEYS) {
    if (out[key]) continue;
    for (let i = 0; i < normalized.length; i++) {
      if (used.has(i)) continue;
      const h = normalized[i];
      if (!h) continue;
      let ok = false;

      if (key === "symbol") {
        ok =
          has(h, ["symbol", "ticker", "scrip", "stock", "company", "security", "instrument"]) &&
          !has(h, ["isin", "price", "qty", "quantity", "value", "pnl", "sector", "industry", "type"]);
      } else if (key === "isin") {
        ok = has(h, ["isin"]);
      } else if (key === "sector") {
        ok = has(h, ["sector", "industry", "asset class", "instrument type", "segment"]);
      } else if (key === "qty") {
        ok =
          has(h, ["qty", "quantity", "shares", "units"]) &&
          !has(h, [
            "price",
            "value",
            "amount",
            "avg",
            "average",
            "pledge",
            "pledged",
            "discrepan",
            "locked",
            "collateral",
            "demat",
            "t1",
            "sold",
            "buy",
            "sell",
            "long",
            "short",
          ]);
      } else if (key === "avgPrice") {
        ok =
          (has(h, ["avg", "average", "buy", "purchase", "cost"]) &&
            has(h, ["price", "cost", "rate"]) &&
            !has(h, ["ltp", "last", "current", "market", "closing", "cmp", "value", "amount", "total", "pnl"])) ||
          h === "cost";
      } else if (key === "ltp") {
        ok =
          has(h, ["ltp", "last", "current", "market", "closing", "cmp", "price", "rate"]) &&
          !has(h, ["avg", "average", "buy", "purchase", "cost", "invested", "value", "amount", "pnl", "total"]);
      } else if (key === "investedValue") {
        ok =
          has(h, ["invested", "investment", "cost value", "total cost", "buy value", "purchase value", "book value", "amount invested"]) &&
          !has(h, ["current", "market", "pnl"]);
      } else if (key === "currentValue") {
        ok =
          has(h, ["current value", "present value", "market value", "valuation", "current worth", "market worth"]) &&
          !has(h, ["invested", "cost", "pnl"]);
      }

      if (ok) {
        claim(key, i);
        break;
      }
    }
  }

  return out;
}

export interface BrokerDetection {
  broker: Broker;
  confidence: number;
}

/**
 * Best-effort broker label from distinctive headers and filename/sheet hints.
 * Mislabeling never changes the numbers — the same canonical mapping runs for
 * every broker — it only drives metadata and the confirmation policy.
 */
export function detectBroker(
  headers: unknown[],
  opts: { filename?: string; sheetName?: string } = {},
): BrokerDetection {
  const normalized = headers.map(normalizeHeader).filter(Boolean);
  const hasHeader = (term: string) => normalized.includes(normalizeHeader(term));
  const scores: Partial<Record<Broker, number>> = {};

  if (
    hasHeader("quantity available") &&
    (hasHeader("previous closing price") || hasHeader("unrealized p&l pct") || hasHeader("unrealized p&l"))
  ) {
    scores.zerodha = 0.99;
  }
  if (
    hasHeader("trading symbol") &&
    (hasHeader("security id") ||
      hasHeader("avg cost price") ||
      hasHeader("available qty") ||
      hasHeader("total qty") ||
      hasHeader("dp qty"))
  ) {
    scores.dhan = 0.92;
  }
  if (hasHeader("stock name") && hasHeader("quantity") && (hasHeader("average price") || hasHeader("avg price"))) {
    scores.groww = 0.86;
  }
  if (hasHeader("instrument") && hasHeader("avg price") && (hasHeader("ltp") || hasHeader("last price"))) {
    scores.upstox = 0.86;
  }
  if (
    hasHeader("company name") &&
    hasHeader("isin") &&
    (hasHeader("current value") || hasHeader("invested value"))
  ) {
    scores.indmoney = 0.84;
  }
  if (hasHeader("instrument") && hasHeader("qty") && (hasHeader("avg price") || hasHeader("buy avg"))) {
    scores.angelone = Math.max(scores.angelone ?? 0, 0.82);
  }

  const hintSource = `${opts.filename ?? ""} ${opts.sheetName ?? ""}`.toLowerCase();
  const hint = (
    [
      ["zerodha", /zerodha|\bkite\b/i],
      ["groww", /groww/i],
      ["dhan", /\bdhan\b/i],
      ["indmoney", /indmoney|ind[_ -]?money|indstocks/i],
      ["upstox", /upstox/i],
      ["angelone", /angel\s*one|angelone/i],
    ] as Array<[Broker, RegExp]>
  ).find(([, re]) => re.test(hintSource));
  if (hint) scores[hint[0]] = Math.max(scores[hint[0]] ?? 0, 0.78);

  let best: Broker = "generic";
  let confidence = 0;
  for (const [broker, score] of Object.entries(scores) as Array<[Broker, number]>) {
    if (score > confidence) {
      best = broker;
      confidence = score;
    }
  }
  return confidence >= 0.75 ? { broker: best, confidence } : { broker: "generic", confidence: 0 };
}

export function matchExtraColumns(headers: unknown[]): {
  qtyLongTerm?: number;
  reportedPnl?: number;
} {
  const normalized = headers.map(normalizeHeader);
  const find = (aliases: readonly string[]) => {
    const normalizedAliases = aliases.map(normalizeHeader);
    return normalized.findIndex((h) => normalizedAliases.includes(h));
  };
  const out: { qtyLongTerm?: number; reportedPnl?: number } = {};
  const longIdx = find(EXTRA_COLUMN_ALIASES.qtyLongTerm);
  if (longIdx >= 0) out.qtyLongTerm = longIdx;
  const pnlIdx = find(EXTRA_COLUMN_ALIASES.reportedPnl);
  if (pnlIdx >= 0) out.reportedPnl = pnlIdx;
  return out;
}
