import type { IntelSummary } from "../stockIntel";
import type { PromiseLedgerPayload } from "../promiseLedgerStore";
import type { IpoAccountabilityPayload } from "../ipoAccountability";
import type { ContagionResult } from "../contagionEngine";
import type { HealthResponse } from "../uiTypes";
import type { VerificationResult } from "../verifier";

export interface PortfolioHolding {
  symbol: string;
  sector?: string;
  currentValue: number;
  weightPct?: number;
  isEtf?: boolean;
  pnl?: number;
  investedValue?: number;
  /** Canonical fields used by tax, risk and richer stock answers. */
  isin?: string;
  qty?: number;
  avgPrice?: number;
  ltp?: number;
  qtyLongTerm?: number | null;
}

export interface PortfolioCitation {
  ticker: string;
  pageNumber: number;
  quote: string;
  sourceUrl: string;
  sourceTitle: string;
  headline?: string;
  category?: string;
}

export type PortfolioAnswerStatus = "answered" | "insufficient" | "refused" | "error";

export type PortfolioBasis = "deterministic" | "model" | "guardrail" | "none";

export interface PortfolioAnswer {
  status: PortfolioAnswerStatus;
  question: string;
  answer: string;
  citations: PortfolioCitation[];
  basis: PortfolioBasis;
  detail?: string;
  /** Structured provenance for follow-ups and the UI "How calculated" row. */
  intent?: string;
  entities?: string[];
  factsUsed?: string[];
  suggestions?: string[];
  explanation?: string;
  provider?: string;
  latencyMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  estProdCostInr?: number;
  /** Independent numeric + citation verification of the composed answer. */
  verification?: VerificationResult;
}

export interface Evidence extends PortfolioCitation {
  claim: string;
  company: string;
  tone: "growth" | "risk" | "guidance";
}

export interface HealthSurveillanceInput {
  symbol: string;
  isin?: string;
  currentValue: number;
  weightPct: number;
  category: string;
  reason: "ASM/GSM" | "T2T series" | "ASM/GSM + T2T";
}

export interface AskHistoryItem {
  question: string;
  intent?: string;
  entities?: string[];
  answer?: string;
  factsUsed?: string[];
}

export interface AskExtras {
  surveillance?: HealthSurveillanceInput[];
  ledger?: PromiseLedgerPayload | null;
  ipo?: IpoAccountabilityPayload | null;
  contagion?: ContagionResult | null;
  health?: HealthResponse | null;
  history?: AskHistoryItem[];
}

export interface HoldingFacts {
  holding: PortfolioHolding;
  symbol: string;
  upper: string;
  sector: string;
  isEtf: boolean;
  value: number;
  weight: number;
  cost: number | null;
  pnl: number | null;
  pnlPct: number | null;
  rank: number;
  intel?: IntelSummary;
  evidence: Evidence[];
}

export interface SectorFacts {
  sector: string;
  value: number;
  equityPct: number;
  portfolioPct: number;
  cost: number | null;
  pnl: number | null;
  pnlPct: number | null;
  holdings: HoldingFacts[];
}

export interface ThemeFacts {
  label: string;
  exposureInr: number;
  exposurePct: number;
  stockCount: number;
  tickers: string[];
  stocks: Evidence[];
}

export interface PortfolioFacts {
  holdings: PortfolioHolding[];
  rows: HoldingFacts[];
  bySymbol: Map<string, HoldingFacts>;
  total: number;
  equity: number;
  etfValue: number;
  invested: number;
  pnl: number;
  pnlPct: number;
  costCovered: number;
  equityCount: number;
  etfCount: number;
  sectors: SectorFacts[];
  sectorByKey: Map<string, SectorFacts>;
  hhi: number;
  effectiveN: number;
  top1Pct: number;
  top2Pct: number;
  top3Pct: number;
  top5Pct: number;
  concentrationBand: "diversified" | "moderate" | "concentrated" | "highly concentrated";
  withPnl: HoldingFacts[];
  byAbs: HoldingFacts[];
  byRoi: HoldingFacts[];
  etfs: HoldingFacts[];
  intel: Map<string, IntelSummary>;
  evidence: Evidence[];
  themes: ThemeFacts[];
  extras: AskExtras;
  weightedPe: { pe: number; coveragePct: number; coveredValue: number } | null;
  indexedCount: number;
  fundamentalsCount: number;
  promises: PromiseLedgerPayload | null;
  ipo: IpoAccountabilityPayload | null;
  contagion: ContagionResult | null;
  history: AskHistoryItem[];
}
