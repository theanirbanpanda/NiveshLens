import fs from "node:fs";
import path from "node:path";
import type { HoldingComputed, HoldingsFileMeta, ParsedHolding } from "./types";
import { computeHoldings, computeRisk, reconcile } from "./riskEngine";
import { computeSurveillance, instrumentsForHoldings, resolveHoldings } from "./instrumentResolver";
import { indexedTickers } from "./corpus";
import { fundamentalsForTickers } from "./stockIntel";
import { query } from "./db";

/**
 * Anonymised showcase portfolio.
 *
 * Symbols and ISINs are real; quantities and cost bases are fictional and the
 * file says so. Prices are the latest stored bhavcopy close, never invented.
 * There is no client id, PAN or uploaded file anywhere in this path.
 */

interface DemoFile {
  label: string;
  note: string;
  holdings: Array<{
    symbol: string;
    isin: string;
    sector: string;
    qty: number;
    avgPrice: number;
    qtyLongTerm: number;
  }>;
}

export interface DemoAnalyzeResponse {
  meta: HoldingsFileMeta;
  holdings: Array<HoldingComputed & { indexed: boolean }>;
  risk: ReturnType<typeof reconcile>;
  indexed: string[];
  unindexed: string[];
}

const round2 = (n: number) => Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;

export function readDemoFile(): DemoFile {
  const file = path.join(process.cwd(), "data", "demo-portfolio.json");
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as DemoFile;
  if (!Array.isArray(parsed.holdings) || parsed.holdings.length === 0) {
    throw new Error("data/demo-portfolio.json has no holdings");
  }
  return parsed;
}

async function latestCloses(isins: string[]): Promise<Map<string, number>> {
  const clean = [...new Set(isins.map((i) => i.toUpperCase()).filter(Boolean))];
  if (clean.length === 0) return new Map();
  const rows = await query<{ isin: string; close: string }>(
    `select distinct on (isin) isin, close::text as close
       from eod_prices
      where isin = any($1::text[]) and close is not null
      order by isin, trade_date desc`,
    [clean],
  );
  const out = new Map<string, number>();
  for (const row of rows) {
    const n = Number(row.close);
    if (Number.isFinite(n) && n > 0) out.set(row.isin.toUpperCase(), n);
  }
  return out;
}

export async function buildDemoPortfolio(): Promise<DemoAnalyzeResponse> {
  const demo = readDemoFile();
  const closes = await latestCloses(demo.holdings.map((h) => h.isin));
  const missingPrices = demo.holdings.filter((h) => !closes.has(h.isin.toUpperCase()));

  const parsed: ParsedHolding[] = demo.holdings.map((h) => {
    const ltp = closes.get(h.isin.toUpperCase()) ?? h.avgPrice;
    const investedValue = round2(h.qty * h.avgPrice);
    const currentValue = round2(h.qty * ltp);
    const pnl = round2(currentValue - investedValue);
    return {
      symbol: h.symbol.toUpperCase(),
      isin: h.isin,
      sector: h.sector,
      qty: h.qty,
      avgPrice: round2(h.avgPrice),
      ltp: round2(ltp),
      investedValue,
      currentValue,
      pnl,
      pnlPct: investedValue > 0 ? round2((pnl / investedValue) * 100) : 0,
      isEtf: /ETF/i.test(h.sector) || /ETF/i.test(h.symbol),
      qtyLongTerm: h.qtyLongTerm,
    };
  });

  const instruments = await instrumentsForHoldings(parsed);
  const resolved = resolveHoldings(parsed, instruments);
  const holdingsRaw = resolved.holdings.map(({ instrument: _instrument, ...holding }) => holding);

  let indexed: Set<string> = new Set();
  try {
    indexed = await indexedTickers();
  } catch {
    indexed = new Set();
  }
  const unindexed = holdingsRaw
    .filter((h) => !h.isEtf)
    .map((h) => h.symbol.toUpperCase())
    .filter((s) => !indexed.has(s));

  let fundamentals: Awaited<ReturnType<typeof fundamentalsForTickers>> = {};
  try {
    fundamentals = await fundamentalsForTickers(holdingsRaw.filter((h) => !h.isEtf).map((h) => h.symbol));
  } catch {
    fundamentals = {};
  }

  const computed = computeHoldings(holdingsRaw);
  const risk = reconcile(
    computeRisk(holdingsRaw, { unindexedSymbols: unindexed, fundamentals }),
    undefined,
  );
  risk.surveillance = computeSurveillance(
    computed.map((h) => ({
      symbol: h.symbol,
      isin: h.isin || instruments.get(h.symbol.toUpperCase())?.isin || "",
      currentValue: h.currentValue,
      weightPct: h.weightPct,
    })),
    instruments,
  );

  const meta: HoldingsFileMeta = {
    broker: "generic",
    format: "xlsx",
    sheetName: demo.label,
    rowCount: parsed.length,
    mappingSource: "manual",
    autoMapped: false,
    warnings: [
      demo.note,
      ...missingPrices.map(
        (h) => `${h.symbol}: no stored close yet; the demo uses its cost basis as the mark.`,
      ),
    ],
  };

  return {
    meta,
    holdings: computed.map((h) => ({ ...h, indexed: indexed.has(h.symbol.toUpperCase()) })),
    risk,
    indexed: [...indexed],
    unindexed,
  };
}
