import type { Evidence, PortfolioAnswer, PortfolioCitation } from "./types";

export const MARKER = "[Portfolio · deterministic]";

export function withMarker(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.endsWith(MARKER) ? clean : `${clean} ${MARKER}`;
}

export function citationOf(e: Evidence | PortfolioCitation): PortfolioCitation {
  return {
    ticker: e.ticker,
    pageNumber: e.pageNumber,
    quote: e.quote,
    sourceUrl: e.sourceUrl,
    sourceTitle: e.sourceTitle,
    headline: e.headline,
    category: e.category,
  };
}

export function snippet(text: string, max = 220): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export interface DoneOptions {
  citations?: PortfolioCitation[];
  factsUsed?: string[];
  entities?: string[];
  status?: PortfolioAnswer["status"];
  suggestions?: string[];
  explanation?: string;
  detail?: string;
}

export function done(
  question: string,
  intent: string,
  answer: string,
  opts: DoneOptions = {},
): PortfolioAnswer {
  const status = opts.status ?? "answered";
  return {
    status,
    question,
    answer: status === "refused" ? answer : withMarker(answer),
    citations: opts.citations ?? [],
    basis: "deterministic",
    detail: opts.detail,
    intent,
    entities: opts.entities,
    factsUsed: opts.factsUsed,
    suggestions: opts.suggestions,
    explanation: opts.explanation,
  };
}

export function insufficient(
  question: string,
  intent: string,
  answer: string,
  opts: Omit<DoneOptions, "status"> = {},
): PortfolioAnswer {
  return done(question, intent, answer, {
    ...opts,
    status: "insufficient",
    suggestions: opts.suggestions ?? [
      "Summarise my portfolio",
      "What are my top holdings?",
      "How diversified am I?",
    ],
  });
}

export function refused(question: string, answer: string, detail: string): PortfolioAnswer {
  return {
    status: "refused",
    question,
    answer,
    citations: [],
    basis: "guardrail",
    detail,
  };
}

export function dedupeCitations(citations: PortfolioCitation[]): PortfolioCitation[] {
  const seen = new Set<string>();
  const out: PortfolioCitation[] = [];
  for (const c of citations) {
    const key = `${c.ticker}:${c.pageNumber}:${c.quote.slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}
