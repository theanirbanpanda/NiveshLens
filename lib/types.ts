/**
 * Shared domain types.
 *
 * Rule of the codebase: money and risk numbers are produced ONLY by
 * lib/riskEngine.ts (plus the per-row arithmetic in lib/parser.ts, which the
 * risk engine re-sums). Models never author a number that reaches the UI.
 */

export type Broker = "zerodha";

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
}

export interface HoldingsFileMeta {
  broker: Broker;
  sheetName: string;
  rowCount: number;
  /** Totals as stated by the file, when the file carries a summary block. */
  brokerSummary?: {
    invested?: number;
    currentValue?: number;
    pnl?: number;
    pnlPct?: number;
  };
  warnings: string[];
}

export interface ParsedPortfolio {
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
  weightPct: number;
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
    sentence: string;
  }>;
  /** Rupee loss if every equity sector drops 15% simultaneously. */
  allSectorsLossInr: number;
  allSectorsLossPct: number;
  perSector: Array<{ sector: string; lossInr: number; lossPctOfPortfolio: number }>;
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
  sectors: SectorSlice[];
  concentration: {
    /** Herfindahl-Hirschman index over equity sectors, 0..1. */
    hhi: number;
    band: "diversified" | "moderate" | "concentrated" | "highly concentrated";
    topSector: string;
    topSectorWeightPct: number;
    top3WeightPct: number;
    /** Top two individual equity holdings as a share of total portfolio value. */
    top2StockConcentrationPct: number;
    top2Stocks: Array<{ symbol: string; weightPct: number }>;
  };
  /** Deterministic, threshold-based observations. No advice language. */
  flags: Array<{
    code:
      | "SINGLE_STOCK_OVER_20"
      | "SECTOR_OVER_40"
      | "TOP3_OVER_60"
      | "ETF_HEAVY"
      | "UNINDEXED_HOLDINGS"
      | "LOSS_OVER_25";
    severity: "info" | "watch" | "high";
    message: string;
    valuePct?: number;
  }>;
  stress15Pct: StressResult;
  reconciliation: {
    brokerInvested?: number;
    brokerCurrentValue?: number;
    deltaInvested: number | null;
    deltaCurrentValue: number | null;
    ok: boolean | null;
  };
}
