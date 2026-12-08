/**
 * Shared domain types.
 *
 * Rule of the codebase: money and risk numbers are produced ONLY by
 * lib/riskEngine.ts. Models never author a number that reaches the UI.
 */

export type Broker = "zerodha";

export interface HoldingInput {
  symbol: string;
  isin: string;
  sector: string;
  instrumentType?: string;
  quantity: number;
  averagePrice: number;
  lastPrice: number;
  /** P&L as stated by the broker file, used only for reconciliation. */
  brokerPnl?: number;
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

export interface Portfolio {
  holdings: HoldingInput[];
  meta: HoldingsFileMeta;
}

export interface HoldingComputed extends HoldingInput {
  invested: number;
  currentValue: number;
  pnl: number;
  pnlPct: number;
  weightPct: number;
  isEtf: boolean;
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
    /** Readable band derived from HHI, not from opinion. */
    band: "diversified" | "moderate" | "concentrated" | "highly concentrated";
    topSector: string;
    topSectorWeightPct: number;
    top3WeightPct: number;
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
