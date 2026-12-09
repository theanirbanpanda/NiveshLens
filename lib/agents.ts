import { z } from "zod";
import { callLLMWithFallback, type Provider } from "./llm";
import { evaluateGuardrail, REFUSAL_TEXT } from "./guardrail";
import { getDocument, type DocumentMeta } from "./corpus";
import { isDatabaseUnavailable } from "./db";
import { retrieve, type RetrievedChunk } from "./retrieval";
import { buildExcerpts, normalize, verifyQuote, withExcerptIds, type VerifiedQuote } from "./verify";

/**
 * Phase 2 agents.
 *
 * Growth Agent  -> concrete positives (volume, mix, capacity, guidance)
 * Risk Agent    -> concrete red flags (margins, competition, delays, demand)
 *
 * Both run in parallel over the SAME ticker-restricted top-8 chunks and both are
 * subject to the same verbatim-quote verifier. Anything that fails verification
 * is dropped, not softened.
 */

const BulletSchema = z.object({
  bullets: z
    .array(
      z.object({
        heading: z.string().min(3).max(60),
        claim: z.string().min(10).max(280),
        quote: z.string().min(40).max(600),
        pageNumber: z.number().int().min(1).max(500),
      }),
    )
    .max(8),
});

const GROWTH_SYSTEM = `You extract positive business developments from an Indian earnings-call transcript.

Rules, all mandatory:
1. Use ONLY the numbered excerpts provided. No outside knowledge, no memory of the company.
2. "quote" must be an EXACT, CONTIGUOUS, CHARACTER-FOR-CHARACTER substring copied from exactly ONE excerpt.
   - Preserve the original spelling, punctuation, spacing and case. Do not correct grammar or tidy the text.
   - Do not paraphrase, summarise, translate, merge two passages, or add any word of your own inside the quote.
   - NEVER use ellipses ("..." or "…"), square-bracket edits, or quotation marks inside the quote.
   - 40-300 characters. Pick the shortest span that still proves the claim.
   - Before returning, search the excerpt text for your quote. If it is not an exact match, omit that bullet.
3. "pageNumber" must be the page number printed in the header of the excerpt you copied from.
4. "claim" is a neutral one-line restatement of what the quote says. No opinions.
5. Return up to 3 items management actually described as improving/growing/expanding.
6. Never output a buy/sell/hold view, a target price or a projection of your own.
7. If the excerpts contain nothing positive and concrete, return {"bullets": []}.`;

const RISK_SYSTEM = `You extract negative or cautionary business developments from an Indian earnings-call transcript.

Rules, all mandatory:
1. Use ONLY the numbered excerpts provided. No outside knowledge, no memory of the company.
2. "quote" must be an EXACT, CONTIGUOUS, CHARACTER-FOR-CHARACTER substring copied from exactly ONE excerpt.
   - Preserve the original spelling, punctuation, spacing and case. Do not correct grammar or tidy the text.
   - Do not paraphrase, summarise, translate, merge two passages, or add any word of your own inside the quote.
   - NEVER use ellipses ("..." or "…"), square-bracket edits, or quotation marks inside the quote.
   - 40-300 characters. Pick the shortest span that still proves the claim.
   - Before returning, search the excerpt text for your quote. If it is not an exact match, omit that bullet.
3. "pageNumber" must be the page number printed in the header of the excerpt you copied from.
4. "claim" is a neutral one-line restatement of what the quote says. No opinions.
5. Return up to 3 items management described as a pressure, decline, delay, cost increase, competitive threat or uncertainty.
6. Never output a buy/sell/hold view, a target price or a projection of your own.
7. If the excerpts contain nothing negative and concrete, return {"bullets": []}.`;

const AnswerSchema = z.object({
  answer: z.string().min(1).max(900),
  citations: z
    .array(z.object({ quote: z.string().min(40).max(600), pageNumber: z.number().int().min(1).max(500) }))
    .max(8),
});

const ASK_SYSTEM = `You answer questions about an Indian company using ONLY the supplied earnings-call excerpts.

Rules, all mandatory:
1. Every factual sentence must be supported by a citation whose quote is a CONTIGUOUS VERBATIM fragment of an excerpt.
   - Copy character-for-character. Never paraphrase inside "quote", never use "..." or "…", never join passages.
   - 40-400 characters.
2. "pageNumber" is the page number printed in the excerpt header.
3. The answer text must cite pages inline as [Page X].
4. If the excerpts do not contain the answer, return {"answer":"NOT_MENTIONED","citations":[]}.
   Do not answer from general knowledge, even if you know the company.
5. No buy/sell/hold, no target price, no forecast, no valuation opinion.
6. Plain English, no jargon. Maximum 120 words.`;

export const NOT_MENTIONED = "Not mentioned in this quarter's filing.";

/**
 * Deterministic absence gate.
 *
 * If fewer than half of the question's content words appear anywhere in the
 * retrieved excerpts, the transcript is not talking about what was asked. This
 * blocks entity-swap questions ("the Antarctic plant", "Formula One
 * sponsorship") before a model can pattern-match a nearby sentence into an
 * answer. It is intentionally conservative: withholding is safer than
 * inventing, and the user can rephrase.
 */
const QUESTION_STOPWORDS = new Set(
  (
    "what did does do management say said about the company companies s and or of in on for to a an is are was were " +
    "how much many which my this that these those you your we our us it its with from by as at be been being " +
    "there their they them he she his her would could should can may might will shall"
  ).split(" "),
);

function contentTerms(question: string): string[] {
  return [
    ...new Set(
      normalize(question)
        .replace(/[^a-z0-9% ]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !QUESTION_STOPWORDS.has(t)),
    ),
  ];
}

function questionCoverage(question: string, excerpts: string): { terms: number; matched: number } {
  const terms = contentTerms(question);
  const matched = terms.filter((t) => excerpts.includes(t)).length;
  return { terms: terms.length, matched };
}

export interface VerifiedBullet extends VerifiedQuote {
  heading: string;
  claim: string;
}

export interface AgentRun {
  bullets: VerifiedBullet[];
  dropped: Array<{ reason: string; claim: string; quote: string; pageNumber: number }>;
  provider: Provider | null;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  estProdCostInr: number;
  error?: string;
}

export interface StockBrief {
  status: "ok";
  ticker: string;
  document: DocumentMeta;
  growth: AgentRun;
  risk: AgentRun;
  generatedAt: string;
  totals: { verified: number; dropped: number; pageMismatches: number };
  provider: Provider | null;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  estCostInr: number;
  estProdCostInr: number;
}

export type StockBriefResult =
  | StockBrief
  | { status: "unindexed"; ticker: string; reason: "etf" | "no_chunks" }
  | { status: "error"; ticker: string; detail: "database_unavailable" };

/** ETF detection from the ticker alone, used before touching the corpus. */
export function looksLikeEtf(ticker: string): boolean {
  return /ETF|BEES|GOLD|SILVER|LIQUID/i.test(ticker);
}

/**
 * Context budget. The verifier compares against the full chunk, but the model
 * only ever sees this trimmed window. Two agents run in parallel, so the cap is
 * deliberately conservative: ~30,000 characters is roughly 7,500 input tokens,
 * plus the short system/user instruction, comfortably under the ~8,000 budget.
 */
const MAX_CONTEXT_CHARS = 30_000;
const MAX_CHUNK_CHARS = 6_000;

function capChunks(chunks: Array<RetrievedChunk & { excerptId: string }>): Array<
  RetrievedChunk & { excerptId: string }
> {
  const out: Array<RetrievedChunk & { excerptId: string }> = [];
  let remaining = MAX_CONTEXT_CHARS;
  for (const chunk of chunks) {
    if (out.length >= 6 || remaining < 600) break;
    const take = Math.min(chunk.content.length, MAX_CHUNK_CHARS, remaining);
    out.push({ ...chunk, content: chunk.content.slice(0, take) });
    remaining -= take + 120; // header + delimiters
  }
  return out;
}

async function runAgent(args: {
  ticker: string;
  system: string;
  query: string;
  chunks: Array<RetrievedChunk & { excerptId: string }>;
  k: number;
}): Promise<AgentRun> {
  if (args.chunks.length === 0) {
    return {
      bullets: [],
      dropped: [],
      provider: null,
      latencyMs: 0,
      tokensIn: 0,
      tokensOut: 0,
      estProdCostInr: 0,
      error: "no_chunks_retrieved",
    };
  }

  const contextChunks = capChunks(args.chunks);
  const excerptText = buildExcerpts(contextChunks);
  const baseUser = `Company ticker: ${args.ticker}
Excerpts (each block starts with [E<n>] ticker | page <n> | document title):

${excerptText}

Return JSON only, matching:
{"bullets":[{"heading":"...","claim":"...","quote":"...","pageNumber":1}]}`;

  const bullets: VerifiedBullet[] = [];
  const dropped: AgentRun["dropped"] = [];
  let provider: Provider | null = null;
  let latencyMs = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let estProdCostInr = 0;

  const runOnce = async (user: string) => {
    const result = await callLLMWithFallback(args.system, user, BulletSchema);
    latencyMs += result.latencyMs;
    tokensIn += result.tokensIn;
    tokensOut += result.tokensOut;
    estProdCostInr += result.estProdCostInr;
    if (!provider || result.provider !== provider) provider = result.provider;
    return result;
  };

  const collect = (result: Awaited<ReturnType<typeof runOnce>>) => {
    for (const b of result.data.bullets) {
      const verdict = verifyQuote(b.quote, b.pageNumber, args.chunks);
      if (!verdict.ok) {
        dropped.push({ reason: verdict.reason, claim: b.claim, quote: b.quote, pageNumber: b.pageNumber });
        continue;
      }
      if (bullets.some((x) => x.chunkId === verdict.value.chunkId && x.quote === verdict.value.quote)) continue;
      bullets.push({ heading: b.heading, claim: b.claim, ...verdict.value });
    }
  };

  try {
    collect(await runOnce(baseUser));

    // One strict retry if the first pass lost a bullet to verification.
    if (dropped.length > 0 && bullets.length < 3) {
      const retryUser = `${baseUser}

STRICT RETRY: your previous attempt contained a quote that does not appear verbatim in the excerpts.
Copy each quote directly from the excerpt text, character for character. Do not join passages.`;
      collect(await runOnce(retryUser));
    }
  } catch (err) {
    return {
      bullets: [],
      dropped,
      provider,
      latencyMs,
      tokensIn,
      tokensOut,
      estProdCostInr,
      error: err instanceof Error ? err.message : "agent_failed",
    };
  }

  return { bullets: bullets.slice(0, 3), dropped, provider, latencyMs, tokensIn, tokensOut, estProdCostInr };
}

export async function generateStockBrief(tickerRaw: string): Promise<StockBriefResult> {
  const ticker = tickerRaw.trim().toUpperCase();
  if (looksLikeEtf(ticker)) return { status: "unindexed", ticker, reason: "etf" };

  let document: DocumentMeta | null;
  let chunks: Array<RetrievedChunk & { excerptId: string }>;
  try {
    document = await getDocument(ticker);
    if (!document) return { status: "unindexed", ticker, reason: "no_chunks" };
    chunks = withExcerptIds(
      await retrieve(ticker, "business performance demand growth margins capacity competition risks", 6),
    );
  } catch (err) {
    if (isDatabaseUnavailable(err)) return { status: "error", ticker, detail: "database_unavailable" };
    throw err;
  }
  if (chunks.length === 0) return { status: "unindexed", ticker, reason: "no_chunks" };

  const [growth, risk] = await Promise.all([
    runAgent({
      ticker,
      system: GROWTH_SYSTEM,
      query: "volume growth market share expansion capacity new products demand distribution margin improvement guidance positive",
      chunks,
      k: 6,
    }),
    runAgent({
      ticker,
      system: RISK_SYSTEM,
      query: "margin pressure decline commodity inflation competitive intensity pricing discount delay risk uncertainty weak demand cost increase",
      chunks,
      k: 6,
    }),
  ]);

  if (growth.error && risk.error) {
    throw new Error(`AGENTS_FAILED: ${growth.error} | ${risk.error}`);
  }

  const all = [...growth.bullets, ...risk.bullets];
  const provider = growth.provider ?? risk.provider;
  return {
    status: "ok",
    ticker,
    document,
    growth,
    risk,
    generatedAt: new Date().toISOString(),
    totals: {
      verified: all.length,
      dropped: growth.dropped.length + risk.dropped.length,
      pageMismatches: all.filter((b) => !b.pageMatched).length,
    },
    provider,
    latencyMs: Math.max(growth.latencyMs, risk.latencyMs),
    tokensIn: growth.tokensIn + risk.tokensIn,
    tokensOut: growth.tokensOut + risk.tokensOut,
    estCostInr: 0,
    estProdCostInr:
      Math.round((growth.estProdCostInr + risk.estProdCostInr) * 10000) / 10000,
  };
}

export type AskStatus = "refused" | "answered" | "insufficient" | "not_indexed" | "error";

export interface AskResult {
  status: AskStatus;
  ticker: string;
  question: string;
  answer: string;
  citations: VerifiedQuote[];
  provider?: Provider;
  latencyMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  estCostInr?: number;
  estProdCostInr?: number;
  detail?: string;
}

export async function askPortfolioQuestion(tickerRaw: string, question: string): Promise<AskResult> {
  const ticker = tickerRaw.trim().toUpperCase();

  // Hard SEBI guardrail first: advice intent never reaches retrieval.
  // Layer 1 is deterministic rules; layer 2 is a model check for ambiguous
  // personal questions only.
  const guard = await evaluateGuardrail(question);
  if (guard.blocked) {
    return {
      status: "refused",
      ticker,
      question,
      answer: REFUSAL_TEXT,
      citations: [],
      detail: `guardrail:${guard.ruleId}`,
    };
  }

  if (looksLikeEtf(ticker)) {
    return {
      status: "not_indexed",
      ticker,
      question,
      answer: `No earnings-call transcript exists for ${ticker} because it is an ETF, so there is nothing to quote.`,
      citations: [],
    };
  }

  let doc: DocumentMeta | null;
  let chunks: Array<RetrievedChunk & { excerptId: string }>;
  try {
    doc = await getDocument(ticker);
    if (!doc) {
      return {
        status: "not_indexed",
        ticker,
        question,
        answer: `No earnings-call transcript is indexed for ${ticker}, so there is nothing to quote. I will not answer from general knowledge.`,
        citations: [],
      };
    }
    chunks = withExcerptIds(await retrieve(ticker, question, 6));
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return {
        status: "error",
        ticker,
        question,
        answer: "The transcript database is temporarily unavailable. Please retry shortly.",
        citations: [],
        detail: "database_unavailable",
      };
    }
    throw err;
  }
  if (chunks.length === 0) {
    return { status: "insufficient", ticker, question, answer: NOT_MENTIONED, citations: [] };
  }

  const coverage = questionCoverage(question, normalize(chunks.map((c) => c.content).join("\n")));
  if (coverage.terms >= 3 && coverage.matched / coverage.terms < 0.5) {
    return {
      status: "insufficient",
      ticker,
      question,
      answer: NOT_MENTIONED,
      citations: [],
      detail: `question_terms_not_in_excerpts:${coverage.matched}/${coverage.terms}`,
    };
  }

  const contextChunks = capChunks(chunks);
  const user = `Ticker: ${ticker}
Question: ${question}

Excerpts:
${contextChunks.map((c) => `[E${c.excerptId.slice(1)}] page ${c.pageNumber}\n"""\n${c.content}\n"""`).join("\n\n")}

Return JSON only: {"answer":"... [Page X] ...","citations":[{"quote":"...","pageNumber":1}]}`;

  type AnswerPayload = z.infer<typeof AnswerSchema>;
  const evaluate = (data: AnswerPayload) => {
    const notMentioned = data.answer.trim().toUpperCase().includes("NOT_MENTIONED");
    const citations: VerifiedQuote[] = [];
    for (const c of data.citations) {
      const verdict = verifyQuote(c.quote, c.pageNumber, chunks);
      if (
        verdict.ok &&
        !citations.some((x) => x.chunkId === verdict.value.chunkId && x.quote === verdict.value.quote)
      ) {
        citations.push(verdict.value);
      }
    }
    // Every inline [Page X] in the answer must correspond to a verified
    // citation. A page number the model wrote from memory is not allowed to
    // survive.
    const inlinePages = [...data.answer.matchAll(/\[Page\s+(\d+)\]/gi)].map((m) => Number(m[1]));
    const verifiedPages = new Set(citations.map((c) => c.pageNumber));
    const inlinePagesVerified = inlinePages.length > 0 && inlinePages.every((p) => verifiedPages.has(p));
    return { notMentioned, citations, inlinePages, inlinePagesVerified };
  };

  let result = await callLLMWithFallback(ASK_SYSTEM, user, AnswerSchema);
  let evaluation = evaluate(result.data);

  // If the answer is grounded but forgot the inline page marker, retry once
  // with an explicit formatting reminder rather than showing an uncited answer.
  if (
    !evaluation.notMentioned &&
    (evaluation.citations.length === 0 || !evaluation.inlinePagesVerified)
  ) {
    const retryUser = `${user}

STRICT RETRY: your previous JSON failed citation formatting.
${
  evaluation.citations.length > 0
    ? `The only pages your quotes actually verified against are: ${[
        ...new Set(evaluation.citations.map((c) => c.pageNumber)),
      ]
        .map((p) => `[Page ${p}]`)
        .join(", ")}.`
    : ""
}
Every factual sentence must end with an inline [Page X] marker, and every [Page X] must be one of those verified pages. Copy quotes character-for-character from the excerpts.`;
    try {
      const retried = await callLLMWithFallback(ASK_SYSTEM, retryUser, AnswerSchema);
      const retryEvaluation = evaluate(retried.data);
      if (
        !retryEvaluation.notMentioned &&
        retryEvaluation.citations.length > 0 &&
        retryEvaluation.inlinePagesVerified
      ) {
        result = {
          ...retried,
          latencyMs: result.latencyMs + retried.latencyMs,
          tokensIn: result.tokensIn + retried.tokensIn,
          tokensOut: result.tokensOut + retried.tokensOut,
          estCostInr: result.estCostInr + retried.estCostInr,
          estProdCostInr: result.estProdCostInr + retried.estProdCostInr,
        };
        evaluation = retryEvaluation;
      }
    } catch {
      // Keep the first evaluation; it is withheld honestly below.
    }
  }

  if (evaluation.notMentioned) {
    return {
      status: "insufficient",
      ticker,
      question,
      answer: NOT_MENTIONED,
      citations: [],
      provider: result.provider,
      latencyMs: result.latencyMs,
      estCostInr: result.estCostInr,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      estProdCostInr: result.estProdCostInr,
    };
  }

  const { citations, inlinePages, inlinePagesVerified } = evaluation;

  if (citations.length === 0 || !inlinePagesVerified) {
    // An answer with no verifiable, inline-cited quote is withheld.
    return {
      status: "insufficient",
      ticker,
      question,
      answer: NOT_MENTIONED,
      citations: [],
      provider: result.provider,
      latencyMs: result.latencyMs,
      estCostInr: result.estCostInr,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      estProdCostInr: result.estProdCostInr,
      detail:
        citations.length === 0
          ? "citations_failed_verification"
          : inlinePages.length === 0
            ? "missing_inline_page_citation"
            : "inline_page_not_verified",
    };
  }

  return {
    status: "answered",
    ticker,
    question,
    answer: result.data.answer,
    citations: citations.slice(0, 4),
    provider: result.provider,
    latencyMs: result.latencyMs,
    estCostInr: result.estCostInr,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    estProdCostInr: result.estProdCostInr,
  };
}
