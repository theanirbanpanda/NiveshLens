/**
 * Client-side response shapes.
 *
 * These mirror what the API routes return and what the workspace components
 * render. They live outside app/page.tsx so the drawer and the workspace tabs
 * can share them without a circular import.
 */

import type { HoldingComputed, HoldingsFileMeta, RiskReport } from "./types";
import type { AuditStatus, PromiseRecord } from "./promiseLedger";
import type { LockinSummary } from "./reg32Lockin";
import type { AnnouncementCategory, AnnouncementSentiment } from "./announcementClassify";

export type ApiHolding = HoldingComputed & { indexed: boolean };

export interface AnalyzeResponse {
  meta: HoldingsFileMeta;
  holdings: ApiHolding[];
  risk: RiskReport;
  indexed: string[];
  unindexed: string[];
}

export interface VerifiedBullet {
  heading: string;
  claim: string;
  quote: string;
  pageNumber: number;
  claimedPageNumber: number;
  pageMatched: boolean;
  sourceUrl: string;
  sourceTitle: string;
  category: string;
}

export interface VerifiedGuidance {
  text: string;
  quote: string;
  pageNumber: number;
  sourceUrl: string;
  sourceTitle: string;
}

export interface AgentRun {
  bullets: VerifiedBullet[];
  guidance: VerifiedGuidance | null;
  dropped: Array<{ reason: string; claim: string; quote: string; pageNumber: number }>;
  provider: string | null;
  latencyMs: number;
  error?: string;
}

export interface Fundamentals {
  source: string;
  fetchedAt: string;
  asOf: string;
  marketCapCr: number | null;
  price: number | null;
  pe: number | null;
  roe: number | null;
  roce: number | null;
  debtToEquity: number | null;
  quarters: Array<{ label: string; salesCr: number | null; opmPct: number | null }>;
  promoter: {
    latestPct: number;
    fourQ: Array<{ label: string; pct: number }>;
    changeBps: number | null;
    pledgePct: number | null;
  } | null;
}

export interface Announcement {
  date: string | null;
  headline: string;
  summary?: string | null;
  pdfUrl: string | null;
  source: string;
}

export interface StockBrief {
  status: "ok";
  ticker: string;
  document: {
    company: string;
    quarter: string;
    title: string;
    sourceUrl: string;
    pages: number;
    chunkCount: number;
  };
  growth: AgentRun;
  risk: AgentRun;
  tone: { label: string; summary: string };
  totals: { verified: number; dropped: number; replaced: number; pageMismatches: number };
  provider: string | null;
  latencyMs: number;
  fundamentals?: Fundamentals | null;
  announcements?: Announcement[];
  cached?: boolean;
  cachedAt?: string;
}

export interface Citation {
  quote: string;
  pageNumber: number;
  claimedPageNumber?: number;
  pageMatched?: boolean;
  sourceUrl: string;
  sourceTitle?: string;
  headline?: string;
  category?: string;
  ticker?: string;
}

export interface VerificationSummary {
  passed: boolean;
  verified_claims: number;
  citations_checked: number;
  tolerance_pct: number;
  unverified_claims: Array<{ claim: string; reason: string; expected?: string }>;
}

export interface AskResult {
  status: "refused" | "answered" | "insufficient" | "not_indexed" | "error" | "degraded";
  answer: string;
  citations: Citation[];
  detail?: string;
  provider?: string;
  latencyMs?: number;
  verification?: VerificationSummary;
}

export interface ThemeStock {
  ticker: string;
  company: string;
  pageNumber: number;
  quote: string;
  headline: string;
  claim: string;
  sourceUrl: string;
  sourceTitle: string;
  exposureInr: number;
  weightPct: number;
}

export interface Theme {
  id: string;
  category: string;
  label: string;
  shared: boolean;
  exposureInr: number;
  exposurePct: number;
  shareOfEquityPct: number;
  stockCount: number;
  stocks: ThemeStock[];
}

export interface FlagsResponse {
  totals: { totalValue: number; equityValue: number; holdings: number; equityHoldings: number };
  coverage: { indexed: number; equityHoldings: number; unindexed: number };
  themes: Theme[];
  promoter: Array<{
    ticker: string;
    company: string;
    latestPct: number;
    changeBps: number | null;
    pledgePct: number | null;
    exposureInr?: number;
    exposurePct: number;
    message: string;
  }>;
  portfolioPe: { pe: number | null; niftyPe: number; premiumPct: number | null; coveredValuePct: number };
  /** Deterministic three-bucket earnings flags across every holding. */
  health: HealthResponse | null;
}

/* ------------------------------------------------------- portfolio health */

export type HealthBucket = "red" | "watch" | "green";

export interface HealthFlag {
  /** Stable across runs: `${ticker}:${code}:${n}`. */
  id: string;
  bucket: HealthBucket;
  ticker: string;
  company: string;
  code: string;
  /** Four to eight words for the scannable main view. */
  headline: string;
  /** Two to three sentences with the arithmetic behind the flag. */
  summary: string;
  /** e.g. "Concall · Q2 FY27", "SEBI Filing", "Exchange Surveillance". */
  sourceLabel: string;
  verbatimQuote: string | null;
  page: number | null;
  sourceUrl: string | null;
  weightPct: number;
  exposureInr: number;
}

export interface HealthResponse {
  red: HealthFlag[];
  watch: HealthFlag[];
  green: HealthFlag[];
  counts: { red: number; watch: number; green: number };
  coverage: { equityHoldings: number; indexedHoldings: number; unindexed: string[] };
  emptyState: string | null;
}

/* ------------------------------------------------- IPO accountability data */

export interface UtilRow {
  isin: string;
  fiscalPeriod: string;
  sourceDocId: string;
  objectName: string;
  originalAllocationCr: number | null;
  revisedAllocationCr: number | null;
  utilizedCumulativeCr: number | null;
  unutilizedCr: number | null;
  deviationFlag: boolean;
  monitoringAgencyRemarks: string | null;
}

export interface UtilizationCheckView {
  isin: string;
  fiscalPeriod: string;
  sourceDocId: string;
  totals: {
    originalCr: number;
    revisedCr: number;
    utilizedCr: number;
    unutilizedCr: number;
    unutilizedPct: number | null;
  };
  reconciledRows: number;
  checkedRows: number;
  allReconciled: boolean;
  tolerancePct: number;
}

export interface IpoAccountabilityResponse {
  asOf: string;
  overhang: LockinSummary;
  utilization: UtilRow[];
  utilizationChecks: UtilizationCheckView[];
  sessionsByIsin: Record<string, number>;
  symbolByIsin: Record<string, string>;
  emptyStates: { lockins: string | null; utilization: string | null };
}

export interface PromiseGroup {
  symbol: string;
  isin: string;
  promises: PromiseRecord[];
  counts: Record<AuditStatus, number>;
  hardCount: number;
  softCount: number;
  trackingLabel: string | null;
}

export interface PromiseLedgerResponse {
  groups: PromiseGroup[];
  totals: {
    promises: number;
    hard: number;
    soft: number;
    pending: number;
    delivered: number;
    missed: number;
    slipped: number;
    revisedDown: number;
    quietlyDropped: number;
    audited: number;
    deliveryRatePct: number | null;
  };
  labels: Record<AuditStatus, string>;
  emptyState: string | null;
}

export interface PortfolioResult {
  status: "answered" | "insufficient" | "refused" | "error";
  answer: string;
  citations: Citation[];
  basis: "deterministic" | "model" | "guardrail" | "none";
  provider?: string;
  latencyMs?: number;
  detail?: string;
  intent?: string;
  entities?: string[];
  factsUsed?: string[];
  suggestions?: string[];
  explanation?: string;
  verification?: VerificationSummary;
}

export interface ApiError {
  error?: string;
  message?: string;
  detail?: string;
  status?: string;
}

export type ScanState = "queued" | "scanning" | "indexed" | "no_filing" | "failed";

export type WorkspaceTab = "overview" | "risks" | "ipo" | "tax" | "ask";

/** Announcement window in days; mirrors the API's accepted values. */
export type AnnouncementDays = 7 | 30 | 90;

/* --------------------------------------------------------- announcements */

export type {
  AnnouncementCategory,
  AnnouncementSentiment,
} from "./announcementClassify";

export interface PortfolioAnnouncement {
  id: string;
  ticker: string;
  company: string;
  isin: string | null;
  category: AnnouncementCategory;
  sentiment: AnnouncementSentiment;
  headline: string;
  summary: string;
  pdfUrl: string | null;
  publishedAt: string;
  source: "BSE" | "Stored filing";
  score: number;
}

export interface AnnouncementsResponse {
  asOf: string;
  days: number;
  announcements: PortfolioAnnouncement[];
  meta: {
    equityHoldings: number;
    skippedEtfs: string[];
    live: number;
    cached: number;
    storedFallbacks: string[];
    failed: Array<{ ticker: string; code: string; reason: string }>;
    counts: Record<AnnouncementSentiment, number>;
    emptyState: string | null;
  };
}
