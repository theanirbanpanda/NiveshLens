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
  `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(n))}`;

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

function deterministicAnswer(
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

  if (/\b(largest|biggest|top|highest)\b.*\b(holding|stock|position)\b|\b(holding|stock|position)\b.*\b(largest|biggest|top|highest)\b/.test(q)) {
    const top = sorted[0];
    if (!top) return null;
    const second = sorted[1];
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `${top.symbol} is your largest holding at ${inr(top.currentValue)}, or ${pct((top.currentValue / (total || 1)) * 100)}% of portfolio value.` +
        (second
          ? ` ${second.symbol} is second at ${inr(second.currentValue)} (${pct((second.currentValue / (total || 1)) * 100)}%).`
          : "") +
        ` [Portfolio · deterministic]`,
      citations: [],
    };
  }

  if (/\b(concentrat|diversif|hhi|top two|top 2)\b/.test(q)) {
    const top1 = sorted[0];
    const top2 = sorted.slice(0, 2).reduce((s, h) => s + h.currentValue, 0);
    const hhi = holdings.reduce((s, h) => s + Math.pow(h.currentValue / (total || 1), 2), 0);
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `Top holding ${top1?.symbol ?? "—"} is ${pct(((top1?.currentValue ?? 0) / (total || 1)) * 100)}% of portfolio value; the top two are ${pct((top2 / (total || 1)) * 100)}%. ` +
        `Herfindahl-Hirschman index across all holdings is ${hhi.toFixed(3)} (0–1; higher is more concentrated). [Portfolio · deterministic]`,
      citations: [],
    };
  }

  if (/\b(sector|industry)\b.*\b(exposure|weight|concentrat|largest|biggest)\b|\b(exposure|weight|concentrat|largest|biggest)\b.*\b(sector|industry)\b/.test(q)) {
    const sectors = new Map<string, number>();
    for (const h of holdings.filter((x) => !x.isEtf)) {
      const key = h.sector || "Unclassified";
      sectors.set(key, (sectors.get(key) ?? 0) + h.currentValue);
    }
    const list = [...sectors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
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

  if (/\b(shared|common|biggest|largest|main|top)\b.*\b(risks?|red flags?|themes?|concerns?)\b|\b(risks?|red flags?|themes?|concerns?)\b.*\b(shared|common|portfolio)\b/.test(q)) {
    if (themes.length === 0) {
      return {
        status: "insufficient",
        question,
        basis: "deterministic",
        answer:
          "No cached, quote-verified red flag is available for your indexed holdings yet, so there is no shared risk theme to report.",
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

  if (/\b(best|worst|biggest|largest|drive|drives|driver|drivers|contribution|contributor)\b.*\b(return|returns|pnl|p&l|performer|wealth)\b|\b(return|returns|pnl|p&l|performer|wealth)\b.*\b(best|worst|biggest|largest|drive|drives|driver|drivers|contribution|contributor)\b/.test(q)) {
    const withPnl = holdings.filter((h) => typeof h.pnl === "number");
    if (withPnl.length === 0) return null;
    const best = [...withPnl].sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0))[0];
    const worst = [...withPnl].sort((a, b) => (a.pnl ?? 0) - (b.pnl ?? 0))[0];
    return {
      status: "answered",
      question,
      basis: "deterministic",
      answer:
        `Your largest absolute gain is ${best.symbol} at ${inr(best.pnl ?? 0)} (${pct((best.pnl ?? 0) / (Math.abs(best.investedValue ?? best.pnl ?? 1) || 1) * 100)}% on cost). ` +
        `The largest absolute loss is ${worst.symbol} at ${inr(worst.pnl ?? 0)}. [Portfolio · deterministic]`,
      citations: [],
    };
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
    return {
      status: "insufficient",
      question,
      answer:
        "None of your indexed holdings has a cached, quote-verified brief yet, so there is no filing evidence to answer that. Scan the holdings first, then ask again.",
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
