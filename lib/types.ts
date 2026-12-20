/**
 * Shared domain types.
 *
 * Rule of the codebase: money and risk numbers are produced ONLY by
 * lib/riskEngine.ts (plus the per-row arithmetic in lib/parser.ts, which the
 * risk engine re-sums). Models never author a number that reaches the UI.
 */

export const BROKER_IDS = [
  "zerodha",
  "groww",
  "dhan",
  "indmoney",
  "upstox",
  "angelone",
  "generic",
] as const;

export type Broker = (typeof BROKER_IDS)[number];

export type FileFormat = "xlsx" | "xls" | "ods" | "csv";

export type MappingSource = "zerodha" | "broker" | "alias" | "model" | "manual";

/** Logical columns the importer maps from any broker file into the canonical template. */
export const HOLDING_COLUMN_KEYS = [
  "symbol",
  "isin",
  "sector",
  "qty",
  "avgPrice",
  "ltp",
  "investedValue",
  "currentValue",
] as const;

export type HoldingColumnKey = (typeof HOLDING_COLUMN_KEYS)[number];

/** Exactly what Phase 1 specifies, Zod-validated at the parser boundary. */
export interface ParsedHolding {
  symbol: string;
  isin: string;
  sector: string;
  qty: number;
  avgPrice: number;
  ltp: number;
  investedValue: number;
  currentValue: number;
  pnl: number;
  pnlPct: number;
  isEtf: boolean;
  /** Zerodha's "Quantity Long Term", when the export carries the column. */
  qtyLongTerm?: number;
  /** Broker-reported "Unrealized P&L", kept for the tax estimate when present. */
  reportedPnl?: number;
}

export interface HoldingsFileMeta {
  broker: Broker;
  format: FileFormat;
  sheetName: string;
  rowCount: number;
  /** Totals as stated by the file, when the file carries a summary block. */
  brokerSummary?: {
    invested?: number;
    currentValue?: number;
    pnl?: number;
    pnlPct?: number;
  };
  /** Header row as found in the file, for the Confirm Columns bar. */
  headers?: string[];
  /** Header name chosen for each logical column. */
  mapping?: Partial<Record<HoldingColumnKey, string>>;
  /** How the columns were resolved. "zerodha" is the exact layout fast path. */
  mappingSource: MappingSource;
  /**
   * Client id printed by the broker in the statement header, e.g.
   * ["Client ID", "SAMPLE-KITE"]. Present only when the file actually prints
   * one; never inferred from the filename or the holdings.
   */
  clientId?: string;
  /** Statement date from the banner ("… as on 2026-12-08"), ISO when parseable. */
  asOfDate?: string;
  /** Original upload name, captured by /api/analyze-portfolio. */
  fileName?: string;
  /** How this workspace was loaded: the bundled sample or a user upload. */
  source?: "sample" | "upload";
  /**
   * True when a non-Zerodha file was auto-mapped, so the UI should ask the user
   * to confirm the detected columns before trusting the numbers.
   */
  autoMapped: boolean;
  warnings: string[];
}

/**
 * Canonical in-memory portfolio document. Every import path (sample or any
 * broker export) normalises into this shape before any risk/tax/ask logic runs.
 */
export interface ParsedPortfolio {
  schemaVersion: 1;
  holdings: ParsedHolding[];
  meta: HoldingsFileMeta;
}

export interface HoldingComputed extends ParsedHolding {
  weightPct: number;
  sectorKey: string;
}

export interface SectorSlice {
  sector: string;
  currentValue: number;
  invested: number;
  /** Share of equity holdings. Sectors sum to ~100%. */
  weightPct: number;
  /** Same number under an explicit name, so the denominator is unambiguous. */
  weightOfEquityPct: number;
  /** Share of TOTAL portfolio value, including ETFs. Sectors sum to equity share. */
  weightOfPortfolioPct: number;
  holdingsCount: number;
}

export interface StressResult {
  /** Sector that loses the most rupees if it drops 15%. */
  worstSector: string;
  lossInr: number;
  lossPctOfPortfolio: number;
  /** Top two sectors by current value, with a plain-English sentence each. */
  topSectors: Array<{
    sector: string;
    lossInr: number;
    lossPctOfPortfolio: number;
    /** Sector share of equity only. */
    weightOfEquityPct: number;
    /** Sector share of total portfolio value, ETFs included. */
    weightOfPortfolioPct: number;
    /** Shows the exact arithmetic so a reader can reconcile the two percentages. */
    sentence: string;
  }>;
  /** Rupee loss if every equity sector drops 15% simultaneously. */
  allSectorsLossInr: number;
  allSectorsLossPct: number;
  perSector: Array<{
    sector: string;
    lossInr: number;
    lossPctOfPortfolio: number;
    weightOfEquityPct: number;
    weightOfPortfolioPct: number;
  }>;
}

export interface RiskReport {
  totals: {
    invested: number;
    currentValue: number;
    pnl: number;
    pnlPct: number;
    equityValue: number;
    etfValue: number;
    etfWeightPct: number;
    holdingsCount: number;
    etfCount: number;
  };
  /** Three-bucket triage. Deterministic thresholds, no model. */
  triage: Array<{
    bucket: "Needs Attention" | "Watch Closely" | "Looking Steady";
    count: number;
    message: string;
    items: string[];
  }>;
  /** Holdings that actually move the portfolio vs sub-2% noise. */
  wealthDrivers: {
    top: Array<{
      symbol: string;
      pnl: number;
      pnlPct: number;
      contributionPct: number;
      weightPct: number;
    }>;
    noise: Array<{ symbol: string; weightPct: number; currentValue: number }>;
    note: string;
  };
  /** Weighted portfolio P/E vs the stated Nifty reference, with coverage. */
  portfolioPe: {
    pe: number | null;
    niftyPe: number;
    premiumPct: number | null;
    coveredWeightPct: number;
    holdings: Array<{ symbol: string; pe: number | null; weightPct: number }>;
    note: string;
  };
  /** Promoter holding / pledge changes from the latest four quarters. */
  promoterRadar: Array<{
    symbol: string;
    latestPct: number;
    changeBps: number | null;
    pledgePct: number | null;
    severity: "info" | "watch" | "high";
    message: string;
  }>;
  /**
   * ASM/GSM surveillance and trade-to-trade exposure, resolved from the
   * instrument master. Optional because a database without instruments data
   * cannot make the claim.
   */
  surveillance?: {
    totalInr: number;
    totalPct: number;
    asmInr: number;
    asmPct: number;
    t2tInr: number;
    t2tPct: number;
    rows: Array<{
      symbol: string;
      isin: string;
      currentValue: number;
      weightPct: number;
      category: string;
      reason: "ASM/GSM" | "T2T series" | "ASM/GSM + T2T";
    }>;
  };
  sectors: SectorSlice[];
  concentration: {
    /** Herfindahl-Hirschman index over equity sectors, 0..1. */
    hhi: number;
    band: "diversified" | "moderate" | "concentrated" | "highly concentrated";
    topSector: string;
    topSectorWeightPct: number;
    /** Same top sector as a share of total portfolio value (ETFs included). */
    topSectorWeightOfPortfolioPct: number;
    top3WeightPct: number;
    /** Top two individual equity holdings as a share of total portfolio value. */
    top2StockConcentrationPct: number;
    top2Stocks: Array<{ symbol: string; weightPct: number }>;
  };
  /**
   * Holding-level concentration, the same way regulators read HHI: weight
   * squared across every position in the file, ETFs included. `effectiveN` is
   * 1/HHI, the number of equal-sized positions that would produce this spread.
   */
  diversification: {
    hhi: number;
    effectiveN: number;
    /** 0 = one position, 100 = perfectly even spread. */
    score: number;
    verdict: "Diversified" | "Balanced" | "Concentrated";
    top5WeightPct: number;
    holdingsCount: number;
  };
  /** Deterministic, threshold-based observations. No advice language. */
  flags: Array<{
    code:
      | "SINGLE_STOCK_OVER_20"
      | "SECTOR_OVER_40"
      | "TOP3_OVER_60"
      | "ETF_HEAVY"
      | "UNINDEXED_HOLDINGS"
      | "LOSS_OVER_25"
      | "PROMOTER_SELLING"
      | "PROMOTER_PLEDGE";
    severity: "info" | "watch" | "high";
    message: string;
    valuePct?: number;
  }>;
  stress15Pct: StressResult;
  /**
   * Explicit denominators for the sector and stress numbers. The UI prints
   * these so "21.11% of equity" cannot be mistaken for "21.11% of the whole
   * portfolio".
   */
  denominators: {
    totalValue: number;
    equityValue: number;
    etfValue: number;
    /** Equity as a share of total value, 0..100. */
    equitySharePct: number;
    /** ETF as a share of total value, 0..100. */
    etfSharePct: number;
    note: string;
  };
  reconciliation: {
    brokerInvested?: number;
    brokerCurrentValue?: number;
    deltaInvested: number | null;
    deltaCurrentValue: number | null;
    ok: boolean | null;
  };
}
