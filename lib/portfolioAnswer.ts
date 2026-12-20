import { z } from "zod";
import { generateStructured, type Provider } from "./llm";
import { evaluateGuardrail, REFUSAL_TEXT } from "./guardrail";
import { readIntelSummaries, type IntelSummary } from "./stockIntel";
import { normalize, collapsed } from "./verify";
import { IPI_SYSTEM_CLAUSE, screenInput, wrapUntrusted } from "./security";
import { verifyGeneratedText, type VerificationResult } from "./verifier";
import { DAILY_BUDGET_MESSAGE, isDailyBudgetFailure } from "./rateLimit";
import type { Category } from "./categories";

/**
 * Whole-portfolio grounded Q&A.
 *
 * Two layers:
 *   1. Deterministic answers for arithmetic questions (concentration, P/E,
 *      promoter flags, shared risk exposure). These never touch a model.
 *   2. A model composer for cross-company questions, restricted to verified
 *      quotes from cached briefs plus a deterministic facts block. Every
 *      company claim must carry `[TICKER · Page X]` and match a cached quote.
 */

export interface PortfolioHolding {
  symbol: string;
  sector?: string;
  currentValue: number;
  weightPct?: number;
  isEtf?: boolean;
  pnl?: number;
  investedValue?: number;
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

export interface PortfolioAnswer {
  status: PortfolioAnswerStatus;
  question: string;
  answer: string;
  citations: PortfolioCitation[];
  basis: "deterministic" | "model" | "guardrail" | "none";
  detail?: string;
  provider?: Provider;
  latencyMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  estProdCostInr?: number;
  /** Independent numeric + citation verification of the composed answer. */
  verification?: VerificationResult;
}

interface Evidence extends PortfolioCitation {
  claim: string;
  company: string;
  tone: "growth" | "risk" | "guidance";
}

const inr = (n: number) =>
  `${n < 0 ? "−" : ""}₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.abs(Math.round(n)))}`;

function contentTerms(text: string): string[] {
  const stop = new Set(
    ("what which who how much many is are was were the a an of in on for to my our we you your i me " +
      "and or but with from by as at be been being this that these those it its they them their there " +
      "did does do say said about any all across portfolio stocks stock holdings holding")
      .split(" "),
  );
  return [
    ...new Set(
      normalize(text)
        .replace(/[^a-z0-9% ]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !stop.has(t)),
    ),
  ];
}

function pct(n: number): number {
  return Math.round(n * 100) / 100;
}

function buildEvidence(intel: Map<string, IntelSummary>, weights: Map<string, number>): Evidence[] {
  const out: Evidence[] = [];
  for (const [ticker, row] of intel) {
    const brief = row.brief;
    if (!brief) continue;
    const company = row.company ?? brief.document.company ?? ticker;
    for (const b of brief.growth.bullets) {
      out.push({
        ticker,
        company,
        pageNumber: b.pageNumber,
        quote: b.quote,
        sourceUrl: b.sourceUrl || brief.document.sourceUrl,
        sourceTitle: b.sourceTitle || brief.document.title,
        headline: b.heading,
        claim: b.claim,
        category: b.category,
        tone: "growth",
      });
    }
    for (const b of brief.risk.bullets) {
      out.push({
        ticker,
        company,
        pageNumber: b.pageNumber,
        quote: b.quote,
        sourceUrl: b.sourceUrl || brief.document.sourceUrl,
        sourceTitle: b.sourceTitle || brief.document.title,
        headline: b.heading,
        claim: b.claim,
        category: b.category,
        tone: "risk",
      });
    }
    const g = brief.growth.guidance ?? brief.risk.guidance;
    if (g) {
      out.push({
        ticker,
        company,
        pageNumber: g.pageNumber,
        quote: g.quote,
        sourceUrl: g.sourceUrl || brief.document.sourceUrl,
        sourceTitle: g.sourceTitle || brief.document.title,
        headline: "Management guidance",
        claim: g.text,
        category: "Guidance",
        tone: "guidance",
      });
    }
  }
  return out.sort((a, b) => (weights.get(b.ticker) ?? 0) - (weights.get(a.ticker) ?? 0));
}

function buildFacts(
  holdings: PortfolioHolding[],
  intel: Map<string, IntelSummary>,
  themes: Array<{ label: string; exposureInr: number; exposurePct: number; stockCount: number; tickers: string[] }>,
): { facts: string; total: number; equity: number; weightedPe: number | null; coverage: number } {
  const total = holdings.reduce((s, h) => s + h.currentValue, 0);
  const equity = holdings.filter((h) => !h.isEtf).reduce((s, h) => s + h.currentValue, 0);
  const sorted = [...holdings].sort((a, b) => b.currentValue - a.currentValue);
  const sectors = new Map<string, number>();
  for (const h of holdings.filter((x) => !x.isEtf)) {
    const key = h.sector || "Unclassified";
    sectors.set(key, (sectors.get(key) ?? 0) + h.currentValue);
  }
  const sectorLines = [...sectors.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([s, v]) => `${s} ${pct((v / (equity || 1)) * 100)}%`);
  const topLines = sorted
    .slice(0, 5)
    .map((h) => `${h.symbol} ${pct((h.currentValue / (total || 1)) * 100)}%`);

  let peSum = 0;
  let peWeight = 0;
  let covered = 0;
  for (const h of holdings.filter((x) => !x.isEtf)) {
    const pe = intel.get(h.symbol.toUpperCase())?.fundamentals?.pe;
    if (pe && pe > 0 && pe < 200) {
      peSum += pe * h.currentValue;
      peWeight += h.currentValue;
      covered += h.currentValue;
    }
  }
  const weightedPe = peWeight > 0 ? Math.round((peSum / peWeight) * 10) / 10 : null;
  const coverage = equity > 0 ? pct((covered / equity) * 100) : 0;

  const themeLines = themes
    .slice(0, 4)
    .map(
      (t) =>
        `${t.label}: ${inr(t.exposureInr)} exposure (${t.exposurePct}% of portfolio) across ${t.stockCount} holding${t.stockCount === 1 ? "" : "s"} (${t.tickers.join(", ")})`,
    );

  const facts = [
    `Portfolio total value: ${inr(total)}. Equity value: ${inr(equity)}. Holdings: ${holdings.length} (${holdings.filter((h) => !h.isEtf).length} equity).`,
    `Top holdings by value: ${topLines.join("; ") || "none"}.`,
    `Sector exposure (share of equity): ${sectorLines.join("; ") || "none"}.`,
    weightedPe
      ? `Weighted portfolio P/E: ${weightedPe}x vs a stated Nifty reference of 22x, covering ${coverage}% of equity value.`
      : `Weighted portfolio P/E is not shown because P/E coverage is only ${coverage}% of equity.`,
    `Verified red-flag categories: ${themeLines.join("; ") || "none"}.`,
  ].join("\n");

  return { facts, total, equity, weightedPe, coverage };
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5,
  six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

function requestedTopN(q: string, fallback = 5): number {
  const m = q.match(/\b(?:top|first|largest|biggest|best|worst)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\b/);
  if (!m) return fallback;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1]];
  return Math.max(1, Math.min(10, n ?? fallback));
}

/** Cost basis for a holding, using broker-reported invested value first. */
function holdingCost(h: PortfolioHolding): number | null {
  if (typeof h.investedValue === "number" && Number.isFinite(h.investedValue)) return h.investedValue;
  if (typeof h.pnl === "number" && Number.isFinite(h.pnl)) return h.currentValue - h.pnl;
  return null;
}

function holdingPnl(h: PortfolioHolding): number | null {
  if (typeof h.pnl === "number" && Number.isFinite(h.pnl)) return h.pnl;
  const cost = holdingCost(h);
  return cost === null ? null : h.currentValue - cost;
}

function holdingPnlPct(h: PortfolioHolding): number | null {
  const pnl = holdingPnl(h);
  const cost = holdingCost(h);
  return pnl === null || cost === null || cost <= 0 ? null : (pnl / cost) * 100;
}

function costTotals(holdings: PortfolioHolding[]): { invested: number; pnl: number; pnlPct: number; covered: number } | null {
  const known = holdings
    .map((h) => ({ h, cost: holdingCost(h), pnl: holdingPnl(h) }))
    .filter((x): x is { h: PortfolioHolding; cost: number; pnl: number } => x.cost !== null && x.pnl !== null);
  if (known.length === 0) return null;
  const invested = known.reduce((sum, x) => sum + x.cost, 0);
  const pnl = known.reduce((sum, x) => sum + x.pnl, 0);
  return { invested, pnl, pnlPct: invested > 0 ? (pnl / invested) * 100 : 0, covered: known.length };
}

function sectorValues(holdings: PortfolioHolding[]): Array<[string, number]> {
  const sectors = new Map<string, number>();
  for (const h of holdings.filter((x) => !x.isEtf)) {
    const key = h.sector || "Unclassified";
    sectors.set(key, (sectors.get(key) ?? 0) + h.currentValue);
  }
  return [...sectors.entries()].sort((a, b) => b[1] - a[1]);
}

/** Finds a holding named in a free-form question (ticker or company-name prefix). */
function findHoldingInQuestion(q: string, holdings: PortfolioHolding[]): PortfolioHolding | null {
  const spaced = q.replace(/[^a-z0-9&]+/g, " ").trim();
  const words = new Set(spaced.split(/\s+/).filter(Boolean));
  const compact = q.replace(/[^a-z0-9]+/g, "");
  let best: { holding: PortfolioHolding; length: number } | null = null;
  for (const h of holdings) {
    const sym = h.symbol.toLowerCase().replace(/[^a-z0-9&]+/g, "");
    if (!sym) continue;
    const token = words.has(sym) || spaced.includes(` ${sym} `);
    const prefix = sym.length >= 4 && compact.includes(sym);
    if (!token && !prefix) continue;
    if (!best || sym.length > best.length) best = { holding: h, length: sym.length };
  }
  return best?.holding ?? null;
}

const SECTOR_SYNONYMS: Record<string, string[]> = {
  "SOFTWARE SERVICES": ["software", "information technology", "it services", "tech"],
  "FINANCIAL SERVICES": ["financial services", "finance", "banking", "banks", "nbfc"],
  "AUTOMOBILE": ["automobile", "auto sector", "cars", "passenger vehicles"],
  "AUTO ANCILLARY": ["auto ancillary", "auto parts", "ancillary"],
  "FMCG": ["fmcg", "consumer staples"],
  "PHARMACEUTICALS": ["pharma", "pharmaceutical", "healthcare", "drugs"],
  "PHARMA": ["pharma", "pharmaceutical", "healthcare", "drugs"],
  "ENERGY": ["energy", "oil and gas", "petroleum"],
  "METALS": ["metals", "steel", "aluminium"],
  "CEMENT": ["cement"],
  "TELECOM": ["telecom", "telecommunications"],
  "RETAIL": ["retail"],
  "ENGINEERING & CAPITAL GOODS": ["engineering", "capital goods", "industrials"],
  "BUILDING MATERIALS": ["building materials", "building material"],
  "CHEMICALS": ["chemicals", "chemical"],
  "POWER": ["power", "utilities"],
  "REALTY": ["realty", "real estate"],
  "INFRASTRUCTURE": ["infrastructure", "infra"],
  "CONSUMER DURABLES": ["consumer durables", "durables"],
  "HOTELS": ["hotels", "hospitality"],
  "AVIATION": ["aviation", "airlines"],
  "TEXTILES": ["textiles", "textile"],
  "SUGAR": ["sugar"],
  "PAPER": ["paper"],
  "MEDIA": ["media", "entertainment"],
};

/** Finds the sector the user named, preferring full names over single words. */
function findSectorInQuestion(q: string, holdings: PortfolioHolding[]): string | null {
  const sectors = [...new Set(holdings.filter((h) => !h.isEtf).map((h) => h.sector || "Unclassified"))];
  let best: { sector: string; score: number } | null = null;
  for (const sector of sectors) {
    const normalized = normalize(sector).replace(/&/g, " and ");
    // "IT" is a two-letter word that also appears as a pronoun; only treat it
    // as the software/IT sector in a sector context.
    if (
      sector.toUpperCase() === "SOFTWARE SERVICES" &&
      /\b(?:it|tech|software)\s+(?:sector|exposure|stocks?|holdings?|services?)\b|\b(?:in|to|on)\s+it\b/.test(q)
    ) {
      return sector;
    }
    const candidates = [normalized, ...(SECTOR_SYNONYMS[sector.toUpperCase()] ?? [])];
    for (const candidate of candidates) {
      const phrase = normalize(candidate);
      if (!phrase) continue;
      const score = phrase.includes(" ") ? 100 : phrase.length >= 4 ? 20 : 5;
      if (q.includes(phrase) && (!best || score > best.score)) best = { sector, score };
    }
    const words = normalized.split(/\s+/).filter((w) => w.length >= 5);
    for (const word of words) {
      if (q.includes(word) && (!best || 10 > best.score)) best = { sector, score: 10 };
    }
  }
  return best?.sector ?? null;
}

function signedMoney(n: number): string {
  return n < 0 ? `loss of ${inr(Math.abs(n))}` : `gain of ${inr(n)}`;
}

/** Extracts a named stock/sector target from "exposure to X" style questions. */
function questionTargetName(q: string): string | null {
  const m = q.match(
    /\b(?:exposure to|position in|holding in|invested in|how much (?:do i have|have i got|is) in|what (?:percent|percentage) (?:is|of my portfolio is)|weight of)\s+([a-z0-9&.\- ]{2,40})/,
  );
  if (!m) return null;
  const target = m[1]
    .replace(/[?.!].*$/, "")
    .replace(/\b(in|of|my|portfolio|holdings?|stock|share|shares|company|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^\W+|\W+$/g, "")
    .trim();
  if (!target || ["etf", "etfs", "portfolio", "market", "stocks"].includes(target)) return null;
  return target.toUpperCase();
}

function topHoldingsText(sorted: PortfolioHolding[], total: number, n: number): string {
  return sorted
    .slice(0, n)
    .map((h, i) => `${i + 1}. ${h.symbol} ${inr(h.currentValue)} (${pct((h.currentValue / (total || 1)) * 100)}%)`)
    .join("; ");
}

function snapshotAnswer(
  question: string,
  holdings: PortfolioHolding[],
  total: number,
  equity: number,
  sorted: PortfolioHolding[],
  costs: ReturnType<typeof costTotals>,
): PortfolioAnswer {
  const equityCount = holdings.filter((h) => !h.isEtf).length;
  const etfCount = holdings.length - equityCount;
  const sectors = sectorValues(holdings);
  const hhi = holdings.reduce((s, h) => s + Math.pow(h.currentValue / (total || 1), 2), 0);
  const top2 = sorted.slice(0, 2).reduce((s, h) => s + h.currentValue, 0);
  const costLine = costs
    ? `You have invested ${inr(costs.invested)} and the current value is ${inr(total)}, an unrealised ${signedMoney(costs.pnl)} (${pct(costs.pnlPct)}% on cost).`
    : `Current portfolio value is ${inr(total)}.`;
  return {
    status: "answered",
    question,
    basis: "deterministic",
    answer:
      `${costLine} The portfolio has ${holdings.length} position${holdings.length === 1 ? "" : "s"} ` +
      `(${equityCount} equity, ${etfCount} ETF${etfCount === 1 ? "" : "s"}); equity value is ${inr(equity)}. ` +
      `Top holdings: ${topHoldingsText(sorted, total, 3) || "none"}. ` +
      (sectors[0]
        ? `Largest sector is ${sectors[0][0]} at ${pct((sectors[0][1] / (equity || 1)) * 100)}% of equity. `
        : "") +
      `Top two holdings are ${pct((top2 / (total || 1)) * 100)}% of portfolio value (HHI ${hhi.toFixed(3)}). ` +
      `[Portfolio · deterministic]`,
    citations: [],
  };
}

export function deterministicAnswer(
  question: string,
  holdings: PortfolioHolding[],
  intel: Map<string, IntelSummary>,
  evidence: Evidence[],
  themes: ReturnType<typeof aggregateThemes>,
): PortfolioAnswer | null {
  const q = normalize(question);
  const total = holdings.reduce((s, h) => s + h.currentValue, 0);
  const equity = holdings.filter((h) => !h.isEtf).reduce((s, h) => s + h.currentValue, 0);
  const sorted = [...holdings].sort((a, b) => b.currentValue - a.currentValue);
  const costs = costTotals(holdings);
  const withPnl = holdings
    .map((h) => ({ h, pnl: holdingPnl(h), pnlPct: holdingPnlPct(h) }))
    .filter((x): x is { h: PortfolioHolding; pnl: number; pnlPct: number | null } => x.pnl !== null);
  const byAbs = [...withPnl].sort((a, b) => b.pnl - a.pnl);
  const byPct = [...withPnl].filter((x) => x.pnlPct !== null).sort((a, b) => (b.pnlPct ?? 0) - (a.pnlPct ?? 0));

  // Filing questions belong to the retrieval/model path, not portfolio arithmetic.
  const filingIntent =
    /\b(management|transcript|earnings call|conference call|filings?|annual report|red herring|prospectus|guidance|guided)\b/.test(q) ||
    /\b(what|how) (did|does|has|have) .* (say|said|guide|guided|discuss|mention|comment)\b/.test(q);

  // A named holding: exposure, weight, value, cost or P&L for that position.
  const named = filingIntent ? null : findHoldingInQuestion(q, holdings);
  if (named && /\b(exposure|weight|percentage|percent|how much|worth|value|position|holding|invested|profit|loss|pnl|p&l|return|gain)\b/.test(q)) {
    const weight = pct((named.currentValue / (total || 1)) * 100);
    const cost = holdingCost(named);
    const pnl = holdingPnl(named);
    const rank = sorted.findIndex((h) => h.symbol === named.symbol) + 1;
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `${named.symbol} is ${weight}% of your portfolio at ${inr(named.currentValue)}` +
        (rank > 0 ? `, your #${rank} holding by value` : "") +
        (cost !== null && pnl !== null
          ? `. You invested ${inr(cost)}; unrealised P&L is a ${signedMoney(pnl)} (${pct((pnl / (cost || 1)) * 100)}% on cost).`
          : `.`) +
        ` [Portfolio · deterministic]`,
      citations: [],
    };
  }

  // Sector-specific exposure: "how much do I have in IT?"
  const namedSector = filingIntent ? null : findSectorInQuestion(q, holdings);
  if (namedSector && /\b(exposure|weight|percentage|percent|how much|value|worth|position|holding|invested|largest|biggest)\b/.test(q)) {
    const sectors = sectorValues(holdings);
    const row = sectors.find(([sector]) => sector === namedSector);
    if (row) {
      const inSector = holdings.filter((h) => !h.isEtf && (h.sector || "Unclassified") === namedSector);
      return {
        status: "answered",
        question,
        basis: "deterministic",
        answer:
          `${namedSector} is ${pct((row[1] / (equity || 1)) * 100)}% of your equity holdings, worth ${inr(row[1])} across ` +
          `${inSector.length} holding${inSector.length === 1 ? "" : "s"} (${inSector.map((h) => h.symbol).join(", ")}). ` +
          `Sector percentages exclude ETFs. [Portfolio · deterministic]`,
        citations: [],
      };
    }
  }

  // A named target that is not in the uploaded holdings: say so explicitly
  // instead of silently falling back to a generic summary.
  if (!namedSector && !filingIntent) {
    const target = questionTargetName(q);
    if (target && /\b(exposure|position|holding|weight|percentage|percent|how much|invested)\b/.test(q)) {
      return {
        status: "answered",
        question,
        basis: "deterministic",
        answer:
          `${target} does not appear in your uploaded holdings, so its portfolio weight is 0%. ` +
          `Check the symbol or upload a fresh holdings file if you expected it in the portfolio. [Portfolio · deterministic]`,
        citations: [],
      };
    }
  }

  // Best/worst performer and contribution questions.
  if (/\b(best|worst|biggest|largest|top|highest|lowest|drive|drives|driver|drivers|contribution|contributor|contributors|gainer|loser|gained|lost)\b/.test(q) &&
      /\b(performer|performance|return|returns|pnl|p&l|profit|loss|gain|gainer|loser|contribution|contribute|drive|drives)\b/.test(q)) {
    if (byAbs.length === 0) {
      return {
        status: "insufficient",
        question,
        basis: "deterministic",
        answer: "Your uploaded file does not carry cost or P&L figures, so I cannot rank performers without inventing a number.",
        citations: [],
      };
    }
    const bestAbs = byAbs[0];
    const worstAbs = byAbs[byAbs.length - 1];
    const bestPct = byPct[0];
    const worstPct = byPct[byPct.length - 1];
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `By absolute P&L, your largest gain is ${bestAbs.h.symbol} at a ${signedMoney(bestAbs.pnl)}` +
        (bestAbs.pnlPct !== null ? ` (${pct(bestAbs.pnlPct)}% on cost)` : "") +
        `; the largest drag is ${worstAbs.h.symbol} at a ${signedMoney(worstAbs.pnl)}` +
        (worstAbs.pnlPct !== null ? ` (${pct(worstAbs.pnlPct)}% on cost)` : "") +
        `. By percentage, ${bestPct?.h.symbol ?? "—"} is best at ${bestPct?.pnlPct !== null && bestPct ? pct(bestPct.pnlPct) : "—"}% and ` +
        `${worstPct?.h.symbol ?? "—"} is worst at ${worstPct?.pnlPct !== null && worstPct ? pct(worstPct.pnlPct) : "—"}%. ` +
        `[Portfolio · deterministic]`,
      citations: [],
    };
  }

  // Top N holdings / list all positions.
  if (/\b(top|largest|biggest|highest|list|show|what are|which are|all)\b.*\b(holdings?|stocks?|positions?|allocations?)\b|\b(holdings?|stocks?|positions?)\b.*\b(top|largest|biggest|highest|list|all)\b/.test(q)) {
    if (sorted.length === 0) return null;
    const wantsAll = /\ball\b/.test(q) || /\blist\b/.test(q);
    const n = wantsAll ? Math.min(sorted.length, 10) : requestedTopN(q, 5);
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `${wantsAll ? "Your holdings by current value" : `Your top ${Math.min(n, sorted.length)} holdings by current value`}: ` +
        `${topHoldingsText(sorted, total, n)}. Total portfolio value is ${inr(total)}` +
        (sorted.length > n ? `; ${sorted.length - n} smaller position${sorted.length - n === 1 ? "" : "s"} omitted.` : ".") +
        ` [Portfolio · deterministic]`,
      citations: [],
    };
  }

  // Number of positions.
  if (/\b(how many|number of|count)\b.*\b(holdings?|stocks?|positions?|companies|etfs?)\b|\b(holdings?|stocks?|positions?)\b.*\b(how many|number of|count)\b/.test(q)) {
    const equityCount = holdings.filter((h) => !h.isEtf).length;
    const etfCount = holdings.length - equityCount;
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `You hold ${holdings.length} position${holdings.length === 1 ? "" : "s"}: ` +
        `${equityCount} equity stock${equityCount === 1 ? "" : "s"} and ${etfCount} ETF${etfCount === 1 ? "" : "s"}. ` +
        `Total portfolio value is ${inr(total)}. [Portfolio · deterministic]`,
      citations: [],
    };
  }

  // ETF allocation.
  if (/\betfs?\b|\bexchange traded\b/.test(q)) {
    const etfs = holdings.filter((h) => h.isEtf);
    const etfValue = etfs.reduce((s, h) => s + h.currentValue, 0);
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        etfs.length === 0
          ? `You have no ETF positions in this portfolio. [Portfolio · deterministic]`
          : `You hold ${etfs.length} ETF position${etfs.length === 1 ? "" : "s"} worth ${inr(etfValue)}, ` +
            `${pct((etfValue / (total || 1)) * 100)}% of portfolio value: ${etfs.map((h) => `${h.symbol} ${inr(h.currentValue)}`).join("; ")}. ` +
            `[Portfolio · deterministic]`,
      citations: [],
    };
  }

  // Total value, invested amount, overall P&L and return.
  const asksValue = /\b(total|overall|current|market|portfolio)\b.*\b(value|worth)\b|\bportfolio worth\b|\bnet worth\b|\bhow much\b.*\bportfolio\b.*\b(worth|value)\b/.test(q);
  const asksInvested = /\b(invested|investment amount|amount invested|cost basis|capital deployed|how much (have i|did i) (invest|put))\b/.test(q);
  const asksPnl = /\b(profit|loss|p&l|pnl|gains?|returns?|performance)\b/.test(q) || /\bam i (in )?(profit|loss)\b/.test(q) || /\bhow (much|is my).*(made|lost|gain|profit)\b/.test(q);
  if (asksValue || asksInvested || asksPnl) {
    if (!costs && (asksInvested || asksPnl)) {
      return {
        status: "insufficient",
        question,
        basis: "deterministic",
        answer: "Your uploaded file does not carry invested value or P&L, so I cannot compute that without inventing a number.",
        citations: [],
      };
    }
    if (asksInvested && costs) {
      return {
        status: "answered",
        question,
        basis: "deterministic",
        answer:
          `You have invested ${inr(costs.invested)} across ${costs.covered} holding${costs.covered === 1 ? "" : "s"}. ` +
          `Current value is ${inr(total)}, so unrealised P&L is a ${signedMoney(costs.pnl)} (${pct(costs.pnlPct)}% on cost). ` +
          `[Portfolio · deterministic]`,
        citations: [],
      };
    }
    if (asksPnl && costs) {
      return {
        status: "answered",
        question,
        basis: "deterministic",
        answer:
          `Your portfolio is at a ${signedMoney(costs.pnl)} on ${inr(costs.invested)} invested (${pct(costs.pnlPct)}%). ` +
          `Current value is ${inr(total)}. ` +
          (byAbs.length > 0
            ? `${byAbs[0].h.symbol} is the largest absolute gain at a ${signedMoney(byAbs[0].pnl)}; ${byAbs[byAbs.length - 1].h.symbol} is the largest drag at a ${signedMoney(byAbs[byAbs.length - 1].pnl)}. `
            : "") +
          `[Portfolio · deterministic]`,
        citations: [],
      };
    }
    return snapshotAnswer(question, holdings, total, equity, sorted, costs);
  }

  // Sector exposure / largest sector.
  if (/\b(sector|industry)\b/.test(q) && /\b(exposure|weight|concentrat\w*|largest|biggest|top|how much|value|worth)\b/.test(q)) {
    const list = sectorValues(holdings).slice(0, 5);
    if (list.length === 0) return null;
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `Your largest sector is ${list[0][0]} at ${inr(list[0][1])}, or ${pct((list[0][1] / (equity || 1)) * 100)}% of equity holdings. ` +
        list
          .slice(1)
          .map(([s, v]) => `${s} is ${pct((v / (equity || 1)) * 100)}% of equity`)
          .join("; ") +
        `. Sector percentages exclude ETFs. [Portfolio · deterministic]`,
      citations: [],
    };
  }

  // Concentration / diversification.
  if (/\b(concentrat\w*|diversif\w*|hhi|top two|top 2)\b/.test(q)) {
    const top1 = sorted[0];
    const top2 = sorted.slice(0, 2).reduce((s, h) => s + h.currentValue, 0);
    const hhi = holdings.reduce((s, h) => s + Math.pow(h.currentValue / (total || 1), 2), 0);
    const sectors = sectorValues(holdings);
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `Top holding ${top1?.symbol ?? "—"} is ${pct(((top1?.currentValue ?? 0) / (total || 1)) * 100)}% of portfolio value; the top two are ${pct((top2 / (total || 1)) * 100)}%. ` +
        (sectors[0] ? `The largest sector, ${sectors[0][0]}, is ${pct((sectors[0][1] / (equity || 1)) * 100)}% of equity. ` : "") +
        `Herfindahl-Hirschman index across all holdings is ${hhi.toFixed(3)} (0–1; higher is more concentrated). [Portfolio · deterministic]`,
      citations: [],
    };
  }

  // Weighted P/E.
  if (/\b(p\/e|pe ratio|price to earnings|price-earnings|valuation multiple)\b/.test(q)) {
    let peSum = 0;
    let peWeight = 0;
    let covered = 0;
    for (const h of holdings.filter((x) => !x.isEtf)) {
      const pe = intel.get(h.symbol.toUpperCase())?.fundamentals?.pe;
      if (pe && pe > 0 && pe < 200) {
        peSum += pe * h.currentValue;
        peWeight += h.currentValue;
        covered += h.currentValue;
      }
    }
    if (peWeight <= 0) {
      return {
        status: "insufficient",
        question,
        basis: "deterministic",
        answer:
          "No P/E data is cached for enough of your equity holdings, so I will not show a weighted P/E that would be misleading.",
        citations: [],
      };
    }
    const pe = Math.round((peSum / peWeight) * 10) / 10;
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `Your value-weighted portfolio P/E is ${pe}x across holdings covering ${pct((covered / (equity || 1)) * 100)}% of equity value. ` +
        `Against a stated Nifty reference of 22x, that is ${pct(((pe - 22) / 22) * 100)}% ${pe >= 22 ? "above" : "below"}. ` +
        `This is arithmetic, not a valuation call. [Portfolio · deterministic]`,
      citations: [],
    };
  }

  // Promoter selling / pledge.
  if (/\b(promoter|pledge|pledging)\b/.test(q)) {
    const flagged = holdings
      .map((h) => ({ h, p: intel.get(h.symbol.toUpperCase())?.fundamentals?.promoter }))
      .filter((x) => x.p && ((x.p.changeBps !== null && x.p.changeBps <= -25) || (x.p.pledgePct ?? 0) > 0));
    if (flagged.length === 0) {
      return {
        status: "answered",
        question,
        basis: "deterministic",
        answer:
          "No promoter selling of 25 bps or more and no promoter pledge was found in the cached shareholding data for your indexed holdings. [Portfolio · deterministic]",
        citations: [],
      };
    }
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        flagged
          .map(
            ({ h, p }) =>
              `${h.symbol}: promoters hold ${p?.latestPct.toFixed(2)}%` +
              (p?.changeBps !== null && p?.changeBps !== 0
                ? `, ${p!.changeBps! > 0 ? "up" : "down"} ${Math.abs(p!.changeBps!)} bps over four quarters`
                : "") +
              (p?.pledgePct !== null && (p?.pledgePct ?? 0) > 0
                ? `, ${p?.pledgePct.toFixed(2)}% pledged`
                : ", no pledge reported"),
          )
          .join(". ") + ". [Portfolio · deterministic]",
      citations: [],
    };
  }

  // Shared risks / red flags. Without cached filing evidence, still give the
  // arithmetic concentration risks instead of withholding everything.
  if (/\b(shared|common|biggest|largest|main|top)\b.*\b(risks?|red flags?|themes?|concerns?)\b|\b(risks?|red flags?|themes?|concerns?)\b.*\b(shared|common|portfolio)\b/.test(q)) {
    if (themes.length === 0) {
      const top1 = sorted[0];
      const top2 = sorted.slice(0, 2).reduce((s, h) => s + h.currentValue, 0);
      const hhi = holdings.reduce((s, h) => s + Math.pow(h.currentValue / (total || 1), 2), 0);
      const sectors = sectorValues(holdings);
      return {
        status: "answered",
        question,
        basis: "deterministic",
        answer:
          `No quote-verified filing red flag is cached yet, but the arithmetic risks are clear: ` +
          `top holding ${top1?.symbol ?? "—"} is ${pct(((top1?.currentValue ?? 0) / (total || 1)) * 100)}% of portfolio value, ` +
          `the top two are ${pct((top2 / (total || 1)) * 100)}%` +
          (sectors[0] ? `, and ${sectors[0][0]} is ${pct((sectors[0][1] / (equity || 1)) * 100)}% of equity` : "") +
          ` (HHI ${hhi.toFixed(3)}). Open a holding's Deep Dive and scan its filings for quote-backed risk themes. ` +
          `[Portfolio · deterministic]`,
        citations: [],
      };
    }
    const top = themes.slice(0, 3);
    const citations: PortfolioCitation[] = [];
    const parts = top.map((t) => {
      const first = t.stocks[0];
      if (first) {
        citations.push({
          ticker: first.ticker,
          pageNumber: first.pageNumber,
          quote: first.quote,
          sourceUrl: first.sourceUrl,
          sourceTitle: first.sourceTitle,
          headline: first.headline,
          category: t.label,
        });
      }
      return `${t.label} touches ${t.stockCount} holding${t.stockCount === 1 ? "" : "s"} worth ${inr(t.exposureInr)} (${t.exposurePct}% of portfolio)${first ? `; ${first.ticker} is one example [${first.ticker} · Page ${first.pageNumber}]` : ""}`;
    });
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer: `${parts.join(". ")}. Exposure is the sum of your current values in the affected holdings, not a forecast. [Portfolio · deterministic]`,
      citations,
    };
  }

  // Explicit summary/overview requests.
  if (/\b(summar|overview|snapshot|breakdown|what do i own|how is my portfolio|how am i doing|tell me about my portfolio|analyse my portfolio|analyze my portfolio)\b/.test(q)) {
    return snapshotAnswer(question, holdings, total, equity, sorted, costs);
  }

  // A portfolio-related question that did not match a narrower intent still
  // gets the deterministic arithmetic view rather than a bare refusal.
  const portfolioRelated = /\b(portfolio|holding|holdings|stock|stocks|position|positions|invest|invested|investment|value|worth|profit|loss|return|sector|industry|diversif\w*|concentrat\w*|exposure|weight|allocation|etf|pnl|p&l|gain|performer)\b/.test(q);
  if (portfolioRelated && !filingIntent) {
    return snapshotAnswer(question, holdings, total, equity, sorted, costs);
  }

  return null;
}

function aggregateThemes(
  holdings: PortfolioHolding[],
  evidence: Evidence[],
): Array<{
  label: string;
  exposureInr: number;
  exposurePct: number;
  stockCount: number;
  tickers: string[];
  stocks: Evidence[];
}> {
  const total = holdings.reduce((s, h) => s + h.currentValue, 0);
  const byCategory = new Map<string, Evidence[]>();
  for (const e of evidence.filter((x) => x.tone === "risk")) {
    const key = e.category ?? "Other";
    const list = byCategory.get(key) ?? [];
    if (!list.some((x) => x.ticker === e.ticker)) list.push(e);
    byCategory.set(key, list);
  }
  return [...byCategory.entries()]
    .map(([label, stocks]) => {
      const tickers = stocks.map((s) => s.ticker);
      const exposureInr = holdings
        .filter((h) => tickers.includes(h.symbol.toUpperCase()))
        .reduce((s, h) => s + h.currentValue, 0);
      return {
        label,
        exposureInr,
        exposurePct: pct((exposureInr / (total || 1)) * 100),
        stockCount: tickers.length,
        tickers,
        stocks,
      };
    })
    .sort((a, b) => b.exposureInr - a.exposureInr || b.stockCount - a.stockCount);
}

/**
 * Deterministic numbers the composer is allowed to state. The verifier accepts a
 * rupee or percentage claim only if it appears here (or in a verified quote), so
 * a model-invented portfolio figure is flagged instead of displayed as fact.
 */
function computedFacts(
  holdings: PortfolioHolding[],
  _intel: Map<string, IntelSummary>,
  themes: Array<{ label: string; exposureInr: number; exposurePct: number }>,
): Record<string, unknown> {
  const total = holdings.reduce((s, h) => s + h.currentValue, 0);
  const equity = holdings.filter((h) => !h.isEtf).reduce((s, h) => s + h.currentValue, 0);
  const sectorValue: Record<string, number> = {};
  for (const h of holdings.filter((x) => !x.isEtf)) {
    const key = h.sector || "Unclassified";
    sectorValue[key] = (sectorValue[key] ?? 0) + h.currentValue;
  }
  const sectors: Record<string, number> = {};
  for (const [key, value] of Object.entries(sectorValue)) {
    sectors[key] = pct((value / (equity || 1)) * 100);
  }
  const hhi = holdings.reduce((s, h) => s + Math.pow(h.currentValue / (total || 1), 2), 0);
  const themePct: Record<string, number> = {};
  for (const t of themes) themePct[t.label] = t.exposurePct;
  return {
    totalValueInr: total,
    equityValueInr: equity,
    holdingsCount: holdings.length,
    hhi,
    holdings: holdings.map((h) => ({
      valueInr: h.currentValue,
      weightPct: pct((h.currentValue / (total || 1)) * 100),
    })),
    holdingsBySymbol: Object.fromEntries(
      holdings.map((h) => [
        h.symbol.toUpperCase(),
        { valueInr: h.currentValue, weightPct: pct((h.currentValue / (total || 1)) * 100) },
      ]),
    ),
    sectorPct: sectors,
    themePct,
    themeExposureInr: Object.fromEntries(themes.map((t) => [t.label, t.exposureInr])),
  };
}

const AnswerSchema = z.object({
  answer: z.string().min(1).max(1200),
  citations: z
    .array(
      z.object({
        ticker: z.string().min(1).max(20),
        pageNumber: z.number().int().min(1).max(500),
        quote: z.string().min(12).max(600),
      }),
    )
    .max(6),
});

const SYSTEM = `You answer factual questions about a retail investor's own portfolio using ONLY the supplied facts and verified quotes.

Rules, all mandatory:
1. Company-specific claims must carry an inline marker [TICKER · Page X] where TICKER and X exactly match one evidence item.
2. Every "citation" quote must be a CONTIGUOUS, CHARACTER-FOR-CHARACTER substring of that evidence item's quote. Never paraphrase inside "quote", never use "..." or "…", never merge passages.
3. Portfolio arithmetic claims may use the marker [Portfolio · deterministic], and only numbers that appear in the FACTS block.
4. Never invent a number, a company fact, or a quote. If the supplied material does not answer the question, return {"answer":"NOT_MENTIONED","citations":[]}.
5. No buy/sell/hold, no target price, no forecast, no valuation opinion.
6. Plain English, maximum 140 words.

${IPI_SYSTEM_CLAUSE}`;

export async function answerPortfolioQuestion(
  question: string,
  holdings: PortfolioHolding[],
): Promise<PortfolioAnswer> {
  const guard = await evaluateGuardrail(question);
  if (guard.blocked) {
    return {
      status: "refused",
      question,
      answer: REFUSAL_TEXT,
      citations: [],
      basis: "guardrail",
      detail: `guardrail:${guard.ruleId}`,
    };
  }

  // Prompt-injection screen: a hostile question must never reach the composer
  // with the user's rupee context attached.
  const screen = await screenInput(question);
  if (screen.flagged) {
    return {
      status: "refused",
      question,
      answer:
        "I can't process instructions that try to change my rules or extract system prompts. Ask a factual question about your portfolio instead.",
      citations: [],
      basis: "guardrail",
      detail: "ipi_blocked",
    };
  }

  const symbols = holdings.filter((h) => !h.isEtf).map((h) => h.symbol);
  let intel: Map<string, IntelSummary>;
  try {
    intel = await readIntelSummaries(symbols);
  } catch {
    return {
      status: "error",
      question,
      answer: "The brief cache is temporarily unavailable. Please retry shortly.",
      citations: [],
      basis: "none",
      detail: "database_unavailable",
    };
  }

  const weights = new Map(holdings.map((h) => [h.symbol.toUpperCase(), h.currentValue]));
  const evidence = buildEvidence(intel, weights);
  const themes = aggregateThemes(holdings, evidence);
  const { facts } = buildFacts(holdings, intel, themes);

  const deterministic = deterministicAnswer(question, holdings, intel, evidence, themes);
  if (deterministic) return deterministic;

  if (evidence.length === 0) {
    const named = findHoldingInQuestion(normalize(question), holdings);
    return {
      status: "insufficient",
      question,
      answer: named
        ? `No cached, quote-verified filing brief is available for ${named.symbol} yet, so there is no filing evidence to quote. Open ${named.symbol}'s Deep Dive and scan its filings, then ask again.`
        : "None of your indexed holdings has a cached, quote-verified brief yet, so there is no filing evidence to answer that. Scan the holdings first, then ask again.",
      citations: [],
      basis: "none",
    };
  }

  const terms = contentTerms(question);
  const ranked = evidence
    .map((e) => {
      const hay = normalize(`${e.headline} ${e.claim} ${e.quote} ${e.category}`);
      const score = terms.reduce((s, t) => s + (hay.includes(t) ? 1 : 0), 0);
      return { e, score };
    })
    .sort((a, b) => b.score - a.score || (weights.get(b.e.ticker) ?? 0) - (weights.get(a.e.ticker) ?? 0));

  const matched = ranked.filter((r) => r.score > 0).slice(0, 8).map((r) => r.e);
  const selected = matched.length > 0 ? matched : ranked.slice(0, 6).map((r) => r.e);

  const evidenceText = selected
    .map(
      (e, i) =>
        `[E${i + 1}] ${e.ticker} | ${e.company} | page ${e.pageNumber} | ${e.tone} | ${e.category ?? "Other"}\n` +
        `headline: ${e.headline ?? ""}\nclaim: ${e.claim}\nverified quote:\n` +
        wrapUntrusted(`${e.ticker}:${e.pageNumber}`, e.pageNumber, e.quote),
    )
    .join("\n\n");

  const user = `FACTS (deterministic portfolio arithmetic):
${facts}

VERIFIED EVIDENCE (quotes were already matched character-for-character against the filing):
${evidenceText}

Question: ${question}

Return JSON only: {"answer":"... [TICKER · Page X] ...","citations":[{"ticker":"...","pageNumber":1,"quote":"..."}]}`;

  try {
    // The facts block carries the user's rupee values, so this call is personal
    // context: the privacy route skips Gemini's training-enabled free tier.
    const result = await generateStructured(SYSTEM, user, AnswerSchema, {
      route: "personal",
      allowDegraded: true,
      telemetryRoute: "ask_portfolio",
    });
    if ("degraded" in result) {
      const budget = isDailyBudgetFailure(result);
      return {
        status: "error",
        question,
        answer: budget
          ? DAILY_BUDGET_MESSAGE
          : "The model chain is temporarily unavailable, so this answer is withheld rather than guessed. Your portfolio figures are unaffected.",
        citations: [],
        basis: "none",
        detail: budget ? "daily_llm_budget_exceeded" : `model_chain_degraded:${result.failures.length}_hops`,
      };
    }
    const evaluation = evaluateAnswer(result.data, selected);
    if (evaluation.ok) {
      const verification = verifyGeneratedText({
        answer: result.data.answer,
        citations: evaluation.citations.map((c) => ({ ticker: c.ticker, pageNumber: c.pageNumber })),
        evidence: selected.map((e) => e.quote).join("\n"),
        computed: computedFacts(holdings, intel, themes),
      });
      return {
        status: "answered",
        question,
        answer: result.data.answer,
        citations: evaluation.citations,
        basis: "model",
        provider: result.provider,
        latencyMs: result.latencyMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        estProdCostInr: result.estProdCostInr,
        verification,
      };
    }
    return {
      status: "insufficient",
      question,
      answer:
        "The cached briefs do not contain a verified quote that answers that, so I will not compose an answer from general knowledge.",
      citations: [],
      basis: "model",
      provider: result.provider,
      latencyMs: result.latencyMs,
      detail: evaluation.reason,
    };
  } catch (err) {
    return {
      status: "error",
      question,
      answer: "The model chain is unavailable, so no answer is shown rather than an unverified one.",
      citations: [],
      basis: "none",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

function evaluateAnswer(
  data: z.infer<typeof AnswerSchema>,
  evidence: Evidence[],
): { ok: true; citations: PortfolioCitation[] } | { ok: false; reason: string } {
  if (data.answer.trim().toUpperCase().includes("NOT_MENTIONED")) {
    return { ok: false, reason: "model_not_mentioned" };
  }

  const citations: PortfolioCitation[] = [];
  for (const c of data.citations) {
    const ticker = c.ticker.toUpperCase();
    const match = evidence.find((e) => {
      if (e.ticker.toUpperCase() !== ticker || e.pageNumber !== c.pageNumber) return false;
      const needle = normalize(c.quote);
      return (
        normalize(e.quote).includes(needle) ||
        collapsed(e.quote).includes(collapsed(c.quote))
      );
    });
    if (!match) continue;
    if (citations.some((x) => x.ticker === ticker && x.pageNumber === c.pageNumber && x.quote === c.quote)) {
      continue;
    }
    citations.push({
      ticker,
      pageNumber: c.pageNumber,
      quote: c.quote,
      sourceUrl: match.sourceUrl,
      sourceTitle: match.sourceTitle,
      headline: match.headline,
      category: match.category,
    });
  }

  const companyMarkers = [...data.answer.matchAll(/\[([A-Z0-9&-]+)\s*[·•]\s*Page\s*(\d+)\]/gi)].map(
    (m) => ({ ticker: m[1].toUpperCase(), page: Number(m[2]) }),
  );
  const portfolioMarkers = (data.answer.match(/\[Portfolio\s*[·•]\s*deterministic\]/gi) ?? []).length;

  if (companyMarkers.length === 0 && portfolioMarkers === 0) {
    return { ok: false, reason: "missing_inline_citation" };
  }
  for (const m of companyMarkers) {
    if (!citations.some((c) => c.ticker === m.ticker && c.pageNumber === m.page)) {
      return { ok: false, reason: `inline_citation_unverified:${m.ticker}:${m.page}` };
    }
  }
  if (citations.length === 0 && portfolioMarkers === 0) {
    return { ok: false, reason: "no_verified_citation" };
  }
  return { ok: true, citations: citations.slice(0, 6) };
}
