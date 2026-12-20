import { detectInjection } from "./security";
import { checkAdviceIntent, shouldEscalateToModel, REFUSAL_TEXT } from "./adviceRules";
import { readIntelSummaries, type IntelSummary } from "./stockIntel";
import { buildEvidence, contentTerms, aggregateThemes } from "./ask/evidence";
import { runDeterministicEngine } from "./ask/composer";
import { lookupFilingChunks } from "./ask/filingLookup";
import { findHoldingsInQuestion } from "./ask/entityLinker";
import { normalizeQuestion } from "./ask/lexicon";
import { citationOf, dedupeCitations, done, insufficient, refused } from "./ask/result";
import type {
  AskExtras,
  Evidence,
  PortfolioAnswer,
  PortfolioCitation,
  PortfolioHolding,
  ThemeFacts,
} from "./ask/types";

export type {
  AskHistoryItem,
  AskExtras,
  Evidence,
  HealthSurveillanceInput,
  PortfolioAnswer,
  PortfolioAnswerStatus,
  PortfolioBasis,
  PortfolioCitation,
  PortfolioHolding,
  ThemeFacts,
} from "./ask/types";

/**
 * Whole-portfolio grounded Q&A wrapper over the deterministic `lib/ask/` engine.
 *
 * There is no external LLM, embedding or network classifier on this path:
 *   1. SEBI advice rules + deterministic ambiguous-advice refusal + regex
 *      prompt-injection screen run first.
 *   2. The fact store + planner + executors answer from uploaded holdings and
 *      cached verified data.
 *   3. Filing questions use cached quote-verified bullets first; if none match,
 *      a Postgres full-text/keyword lookup returns verbatim chunks with page
 *      citations. No answer is invented from general knowledge.
 */

/** Pure deterministic entry point used by tests and the API wrapper. */
export function deterministicAnswer(
  question: string,
  holdings: PortfolioHolding[],
  intel: Map<string, IntelSummary>,
  evidence: Evidence[],
  themes: ThemeFacts[],
  extras?: AskExtras,
): PortfolioAnswer | null {
  return runDeterministicEngine({ question, holdings, intel, evidence, themes, extras });
}

/**
 * Zero-network pre-flight screen for the portfolio Ask path. Returns a refusal
 * when the question tries prompt injection, asks for regulated advice, or is an
 * ambiguous personal-finance question the legacy stock path would escalate.
 * Returns null when the question may proceed to the deterministic engine.
 */
export function guardPortfolioQuestion(question: string): PortfolioAnswer | null {
  const injection = detectInjection(question);
  if (injection.flagged) {
    return refused(
      question,
      "I can't process instructions that try to change my rules or extract system prompts. Ask a factual question about your portfolio instead.",
      "ipi_blocked",
    );
  }
  const guard = checkAdviceIntent(question);
  if (guard.blocked) {
    return refused(question, REFUSAL_TEXT, `guardrail:${guard.ruleId}`);
  }
  if (shouldEscalateToModel(question)) {
    return refused(question, REFUSAL_TEXT, "guardrail:ambiguous_personal_finance");
  }
  return null;
}

export async function answerPortfolioQuestion(
  question: string,
  holdings: PortfolioHolding[],
  extras?: AskExtras,
): Promise<PortfolioAnswer> {
  const blocked = guardPortfolioQuestion(question);
  if (blocked) return blocked;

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
  const deterministic = runDeterministicEngine({
    question,
    holdings,
    intel,
    evidence,
    themes,
    extras,
  });
  if (deterministic) return deterministic;

  // 3. Filing question with no cached brief match: deterministic Postgres
  // full-text/keyword retrieval over stored filing chunks.
  const q = normalizeQuestion(question);
  const terms = contentTerms(question).filter((t) => !["management", "company", "transcript", "filing", "call", "quarter"].includes(t));
  const searchTerms = terms.length > 0 ? terms.slice(0, 6) : ["margin", "demand", "capacity", "risk"];
  const named = findHoldingsInQuestion(q, holdings, intel).map((h) => h.symbol);
  const targets =
    named.length > 0
      ? named
      : holdings
          .filter((h) => !h.isEtf)
          .sort((a, b) => b.currentValue - a.currentValue)
          .slice(0, 16)
          .map((h) => h.symbol);
  if (targets.length === 0) {
    return insufficient(
      question,
      "filing",
      "No indexed equity holding is available to search filing chunks for this question.",
      { factsUsed: ["uploadedHoldings"] },
    );
  }

  let hitGroups: Awaited<ReturnType<typeof lookupFilingChunks>>[] = [];
  try {
    hitGroups = await Promise.all(targets.map((symbol) => lookupFilingChunks(symbol, searchTerms, 3)));
  } catch {
    return {
      status: "error",
      question,
      answer: "The filing index is temporarily unavailable. Please retry shortly.",
      citations: [],
      basis: "none",
      detail: "database_unavailable",
    };
  }
  const hits = hitGroups
    .flat()
    .map((h) => {
      const hay = h.excerpt.toLowerCase();
      const score = searchTerms.reduce((s, t) => s + (hay.includes(t.toLowerCase()) ? 1 : 0), 0);
      return { h, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.h.symbol.localeCompare(b.h.symbol))
    .slice(0, 3)
    .map((x) => x.h);

  if (hits.length === 0) {
    return insufficient(
      question,
      "filing",
      "No verbatim passage in the indexed filings matched that question closely enough, so I will not compose an answer from general knowledge. Try naming the company and a topic such as margins, demand, capacity, capex or guidance.",
      { factsUsed: ["indexedFilingChunks"], suggestions: ["What did management say about margins?", "What are the biggest shared risks?"] },
    );
  }

  const citations: PortfolioCitation[] = hits.map((h) => ({
    ticker: h.symbol,
    pageNumber: h.pageNumber,
    quote: h.excerpt,
    sourceUrl: h.sourceUrl,
    sourceTitle: h.title,
    headline: h.quarter ? `Filing · ${h.quarter}` : "Filing excerpt",
    category: "Verbatim filing excerpt",
  }));
  const lines = hits.map(
    (h) => `${h.symbol} (${h.title}${h.quarter ? `, ${h.quarter}` : ""}) — “${h.excerpt}” [${h.symbol} · Page ${h.pageNumber}]`,
  );
  return done(question, "filing", `From the indexed filings, the matching verbatim passage${hits.length === 1 ? "" : "s"}: ${lines.join(" ")}`, {
    citations: dedupeCitations(citations),
    entities: [...new Set(hits.map((h) => h.symbol))],
    factsUsed: ["indexedFilingChunks"],
    explanation:
      "Chunks were retrieved from Postgres by full-text/keyword match within the company's ISIN scope; the excerpt is copied verbatim and the page number comes from the stored chunk row.",
    suggestions: ["What did management say about margins?", "What are the biggest shared risks?"],
  });
}
