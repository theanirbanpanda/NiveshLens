/**
 * Client-side response shapes.
 *
 * These mirror what the API routes return and what the workspace components
 * render. They live outside app/page.tsx so the drawer and the workspace tabs
 * can share them without a circular import.
 */

import type { HoldingComputed, HoldingsFileMeta, RiskReport } from "./types";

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
}

export interface PortfolioResult {
  status: "answered" | "insufficient" | "refused" | "error";
  answer: string;
  citations: Citation[];
  basis: "deterministic" | "model" | "guardrail" | "none";
  provider?: string;
  latencyMs?: number;
  detail?: string;
  verification?: VerificationSummary;
}

export interface ApiError {
  error?: string;
  message?: string;
  detail?: string;
  status?: string;
}

export type ScanState = "queued" | "scanning" | "indexed" | "no_filing" | "failed";

export type WorkspaceTab = "overview" | "risks" | "ipo" | "tax";
