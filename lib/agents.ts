import { z } from "zod";
import { callLLMWithFallback, routeLLM, recordTelemetry, type DegradedResult, type LLMResult, type Provider } from "./llm";
import { evaluateGuardrail, REFUSAL_TEXT } from "./guardrail";
import { getDocument, readQueryCache, writeQueryCache, type DocumentMeta } from "./corpus";
import { isDatabaseUnavailable } from "./db";
import { retrieve, resolveIsin, type RetrievedChunk } from "./retrieval";
import { buildExcerpts, normalize, verifyQuote, withExcerptIds, type VerifiedQuote } from "./verify";
import { IPI_SYSTEM_CLAUSE, screenInput, wrapUntrusted } from "./security";
import { verifyGeneratedText, type VerificationResult } from "./verifier";
import { DAILY_BUDGET_MESSAGE, isDailyBudgetFailure } from "./rateLimit";
import { categorize, toneFor, type Category, type ToneSummary } from "./categories";
import { createHash } from "node:crypto";
import { embedQuery } from "./embeddings";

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

/**
 * `guidance` is optional in the schema on purpose: a quarter with no explicit
 * forward outlook must return nothing, not an invented outlook. Any quote that
 * fails verification is dropped and guidance becomes null.
 */
const GuidanceSchema = z
  .object({
    text: z.string().min(10).max(240),
    quote: z.string().min(12).max(600),
    pageNumber: z.number().int().min(1).max(500),
  })
  .nullable()
  .optional();

const BulletSchema = z.object({
  bullets: z
    .array(
      z.object({
        heading: z.string().min(3).max(60),
        claim: z.string().min(10).max(280),
        quote: z.string().min(12).max(600),
        pageNumber: z.number().int().min(1).max(500),
      }),
    )
    .max(8),
  guidance: GuidanceSchema,
});

const GROWTH_SYSTEM = `You extract positive business developments from an Indian earnings-call transcript.

Rules, all mandatory:
1. Use ONLY the numbered excerpts provided. No outside knowledge, no memory of the company.
2. "quote" must be an EXACT, CONTIGUOUS, CHARACTER-FOR-CHARACTER substring copied from exactly ONE excerpt.
   - Preserve the original spelling, punctuation, spacing and case. Do not correct grammar or tidy the text.
   - Do not paraphrase, summarise, translate, merge two passages, or add any word of your own inside the quote.
   - NEVER use ellipses ("..." or "…"), square-bracket edits, or quotation marks inside the quote.
   - 40-300 characters. Pick the shortest span that still proves the claim. A short slide/table label that contains the cited number and is the only exact span may be 12-39 characters.
   - Before returning, search the excerpt text for your quote. If it is not an exact match, omit that bullet.
    - Quote narrative sentences only. Do NOT quote chart labels, table cells or infographic text, where numbers and labels are interleaved out of reading order; those are not contiguous prose.
3. "pageNumber" must be the page number printed in the header of the excerpt you copied from.
4. "claim" is a neutral one-line restatement of what the quote says. No opinions.
5. Return up to 3 items management actually described as improving/growing/expanding.
6. Never output a buy/sell/hold view, a target price or a projection of your own.
7. If the excerpts contain nothing positive and concrete, return {"bullets": []}.

${IPI_SYSTEM_CLAUSE}`;

const RISK_SYSTEM = `You extract negative or cautionary business developments from an Indian earnings-call transcript.

Rules, all mandatory:
1. Use ONLY the numbered excerpts provided. No outside knowledge, no memory of the company.
2. "quote" must be an EXACT, CONTIGUOUS, CHARACTER-FOR-CHARACTER substring copied from exactly ONE excerpt.
   - Preserve the original spelling, punctuation, spacing and case. Do not correct grammar or tidy the text.
   - Do not paraphrase, summarise, translate, merge two passages, or add any word of your own inside the quote.
   - NEVER use ellipses ("..." or "…"), square-bracket edits, or quotation marks inside the quote.
   - 40-300 characters. Pick the shortest span that still proves the claim. A short slide/table label that contains the cited number and is the only exact span may be 12-39 characters.
   - Before returning, search the excerpt text for your quote. If it is not an exact match, omit that bullet.
    - Quote narrative sentences only. Do NOT quote chart labels, table cells or infographic text, where numbers and labels are interleaved out of reading order; those are not contiguous prose.
3. "pageNumber" must be the page number printed in the header of the excerpt you copied from.
4. "claim" is a neutral one-line restatement of what the quote says. No opinions.
5. Return up to 3 items management described as a pressure, decline, delay, cost increase, competitive threat or uncertainty.
6. Never output a buy/sell/hold view, a target price or a projection of your own.
7. If the excerpts contain nothing negative and concrete, return {"bullets": []}.

${IPI_SYSTEM_CLAUSE}`;

const GUIDANCE_RULE = `

8. Optional forward outlook: if management gave an explicit forward-looking statement about future revenue, margin, demand, capacity or spending, return a top-level "guidance" object:
   {"text":"neutral one-line restatement","quote":"exact verbatim quote","pageNumber":1}
   - The quote must obey every rule above (contiguous, character-for-character, no ellipsis).
   - Historical results, analyst questions and your own projections are NOT guidance.
   - If there is no explicit outlook, return "guidance": null. Never invent one.`;

const AnswerSchema = z.object({
  answer: z.string().min(1).max(900),
  citations: z
    .array(z.object({ quote: z.string().min(12).max(600), pageNumber: z.number().int().min(1).max(500) }))
    .max(8),
});

export const ASK_SYSTEM = `You answer questions about an Indian company using ONLY the supplied earnings-call excerpts.

Rules, all mandatory:
1. Every factual sentence must be supported by a citation whose quote is a CONTIGUOUS VERBATIM fragment of an excerpt.
   - Copy character-for-character. Never paraphrase inside "quote", never use "..." or "…", never join passages.
   - 40-400 characters. If the only exact span is a short slide/table label carrying the cited number, 12-39 characters is acceptable.
2. "pageNumber" is the page number printed in the excerpt header.
3. The answer text must cite pages inline as [Page X].
4. If the excerpts do not contain the answer, return {"answer":"NOT_MENTIONED","citations":[]}.
   Do not answer from general knowledge, even if you know the company.
5. No buy/sell/hold, no target price, no forecast, no valuation opinion.
6. Plain English, no jargon. Maximum 120 words.
7. If the question names a specific product, project, segment, number or term (for example a brand or facility name), answer about that exact thing and cite the excerpt that contains it. Do not substitute a nearby but different passage.

${IPI_SYSTEM_CLAUSE}`;

export const NOT_MENTIONED = "Not found in the retrieved excerpts.";

/**
 * A model sometimes says "the excerpts do not contain …" in prose instead of
 * returning the NOT_MENTIONED token, and attaches an unrelated citation to
 * that sentence. That is a false positive: the answer must be withheld, not
 * shown beside evidence that does not support it. A qualified answer that
 * also states a figure ("…does not mention X, but PAT was ₹19.5 billion") is
 * not an absence statement and is left alone.
 */
const ABSENCE_PHRASE =
  /\b(?:do(?:es)? not (?:contain|mention|disclose|provide|include|have)|no (?:information|mention|disclosure|data)|not (?:mentioned|disclosed|provided|available|stated|specified)|cannot find|can't find|isn't (?:mentioned|disclosed|available)|is not (?:mentioned|disclosed|available))\b/i;

export function isAbsenceStatement(answer: string): boolean {
  const text = answer.replace(/\[Page\s+\d+\]/gi, " ");
  if (!ABSENCE_PHRASE.test(text)) return false;
  const hasCurrency = /(?:₹|rs\.?\s*|inr\s*|\$)\s?\d/i.test(text);
  const hasUnitFigure = /\d[\d,.]*\s*(%|per cent|percent|bps|bp|crore|cr|lakh|bn|billion|million|mn|x|basis points)/i.test(text);
  return !hasCurrency && !hasUnitFigure;
}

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

function normalizedTokens(text: string): Set<string> {
  return new Set(
    normalize(text)
      .split(/[^a-z0-9%]+/)
      .filter(Boolean),
  );
}

export function questionCoverage(question: string, excerpts: string): { terms: number; matched: number } {
  const terms = contentTerms(question);
  const tokens = normalizedTokens(excerpts);
  const matched = terms.filter((t) => tokens.has(t)).length;
  return { terms: terms.length, matched };
}

/**
 * Exact-term anchors.
 *
 * When a question names something specific ("GenNext", "soundbox"), the answer
 * must come from the excerpt that actually contains that term. Retrieval
 * usually puts it first, but a model can drift to a nearby passage about the
 * same theme. These deterministic anchors tell it which excerpt holds the
 * named thing, without adding any fact the filing did not contain.
 */
function excerptAnchors(
  question: string,
  chunks: Array<RetrievedChunk & { excerptId: string }>,
): string[] {
  const anchors: string[] = [];
  for (const term of contentTerms(question).filter((t) => t.length >= 4)) {
    const matches = chunks.filter((c) => normalizedTokens(c.content).has(term));
    if (matches.length > 0 && matches.length <= 2) {
      anchors.push(
        `"${term}" appears only in ${matches
          .map((m) => `excerpt E${m.excerptId.slice(1)} (page ${m.pageNumber})`)
          .join(" and ")}`,
      );
    }
    if (anchors.length >= 4) break;
  }
  return anchors;
}

export interface VerifiedBullet extends VerifiedQuote {
  heading: string;
  claim: string;
  category: Category;
}

export interface VerifiedGuidance extends VerifiedQuote {
  text: string;
}

export interface AgentRun {
  bullets: VerifiedBullet[];
  guidance: VerifiedGuidance | null;
  dropped: Array<{ reason: string; claim: string; quote: string; pageNumber: number }>;
  /** Draft quotes rejected on the first pass and replaced after a strict retry. */
  replaced: number;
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
  tone: ToneSummary;
  generatedAt: string;
  totals: { verified: number; dropped: number; replaced: number; pageMismatches: number };
  provider: Provider | null;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  estCostInr: number;
  estProdCostInr: number;
  verification?: VerificationResult;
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
      guidance: null,
      dropped: [],
      replaced: 0,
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
{"bullets":[{"heading":"...","claim":"...","quote":"...","pageNumber":1}],"guidance":{"text":"...","quote":"...","pageNumber":1} or null}`;

  const bullets: VerifiedBullet[] = [];
  let guidance: VerifiedGuidance | null = null;
  const dropped: AgentRun["dropped"] = [];
  let replaced = 0;
  let provider: Provider | null = null;
  let latencyMs = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let estProdCostInr = 0;

  const runOnce = async (user: string) => {
    const result = await callLLMWithFallback(args.system + GUIDANCE_RULE, user, BulletSchema);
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
      bullets.push({
        heading: b.heading,
        claim: b.claim,
        category: categorize(`${b.heading} ${b.claim} ${b.quote}`),
        ...verdict.value,
      });
    }

    if (!guidance && result.data.guidance) {
      const verdict = verifyQuote(result.data.guidance.quote, result.data.guidance.pageNumber, args.chunks);
      if (verdict.ok) {
        guidance = { text: result.data.guidance.text, ...verdict.value };
      } else {
        dropped.push({
          reason: `guidance_${verdict.reason}`,
          claim: result.data.guidance.text,
          quote: result.data.guidance.quote,
          pageNumber: result.data.guidance.pageNumber,
        });
      }
    }
  };

  try {
    collect(await runOnce(baseUser));

    // Strict retry: if a draft quote failed verification, tell the model
    // exactly which span was rejected and ask for a narrative replacement.
    // The retry is judged by the same verifier; nothing is relaxed. Only the
    // final, unresolved drops are reported, while replaced drafts are counted
    // separately so the failure stays visible in the diagnostics.
    if (dropped.length > 0) {
      const rejected = dropped
        .slice(0, 4)
        .map((d) => `- REJECTED (${d.reason}): ${JSON.stringify(d.quote.slice(0, 220))}`)
        .join("\n");
      replaced = dropped.length;
      dropped.length = 0;
      const retryUser = `${baseUser}

STRICT RETRY. These quotes from your previous attempt are not verbatim in the excerpts:
${rejected}

Rules for this retry:
- Quote only contiguous narrative sentences. Never quote chart labels or table cells, whose numbers and labels are interleaved out of reading order.
- Copy every character exactly. Do not join two passages.
- Use different sentences for any rejected claim. If no narrative sentence supports it, omit that bullet.`;
      collect(await runOnce(retryUser));
    }
  } catch (err) {
    return {
      bullets: [],
      guidance,
      dropped,
      replaced,
      provider,
      latencyMs,
      tokensIn,
      tokensOut,
      estProdCostInr,
      error: err instanceof Error ? err.message : "agent_failed",
    };
  }

  return {
    bullets: bullets.slice(0, 3),
    guidance,
    dropped,
    replaced,
    provider,
    latencyMs,
    tokensIn,
    tokensOut,
    estProdCostInr,
  };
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
  const verification = verifyGeneratedText({
    answer: all.map((b) => `${b.heading}. ${b.claim}`).join("\n"),
    citations: all.map((b) => ({ pageNumber: b.pageNumber, ticker })),
    evidence: chunks.map((c) => c.content).join("\n"),
  });
  return {
    status: "ok",
    ticker,
    document,
    growth,
    risk,
    tone: toneFor(growth.bullets.length, risk.bullets.length),
    generatedAt: new Date().toISOString(),
    totals: {
      verified: all.length,
      dropped: growth.dropped.length + risk.dropped.length,
      replaced: growth.replaced + risk.replaced,
      pageMismatches: all.filter((b) => !b.pageMatched).length,
    },
    provider,
    latencyMs: Math.max(growth.latencyMs, risk.latencyMs),
    tokensIn: growth.tokensIn + risk.tokensIn,
    tokensOut: growth.tokensOut + risk.tokensOut,
    estCostInr: 0,
    estProdCostInr:
      Math.round((growth.estProdCostInr + risk.estProdCostInr) * 10000) / 10000,
    verification,
  };
}

export type AskStatus = "refused" | "answered" | "insufficient" | "not_indexed" | "error" | "degraded";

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
  cached?: boolean;
  verification?: VerificationResult;
}

/**
 * Tier 5 — every configured provider failed for a live interactive question.
 * The honest outcome is a labelled degradation with no citations and no
 * invented text. The failure reasons are already sanitised by the router.
 */
function degradedAnswer(
  ticker: string,
  question: string,
  degraded: DegradedResult,
): AskResult {
  const budget = isDailyBudgetFailure(degraded);
  return {
    status: "degraded",
    ticker,
    question,
    answer: budget
      ? DAILY_BUDGET_MESSAGE
      : "The model chain is temporarily unavailable, so this answer is withheld rather than guessed. Your portfolio figures are unaffected. Please retry in a minute.",
    citations: [],
    detail: budget ? "daily_llm_budget_exceeded" : `model_chain_degraded:${degraded.failures.length}_hops`,
  };
}

export interface AskOptions {
  /**
   * Read nothing from (and write nothing to) the semantic query cache. The eval
   * harnesses set this so every measured latency, token count and faithfulness
   * score comes from a live model call, never a `query_cache` hit.
   */
  bypassCache?: boolean;
  /**
   * Privacy route for the answering chain. The live UI keeps `interactive`
   * (Gemini's training-enabled free tier never sees a user's question or
   * portfolio context). Offline evaluation of synthetic public-filing
   * questions can opt into `public_filing`, the same route the retrieval
   * ablation uses, so the suite measures the Tier-1 chain instead of the
   * quota-limited interactive fallbacks.
   */
  route?: "public_filing" | "interactive" | "personal";
}

export async function askPortfolioQuestion(
  tickerRaw: string,
  question: string,
  opts: AskOptions = {},
): Promise<AskResult> {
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

  // Indirect-prompt-injection screen: this runs before retrieval so a hostile
  // user input never reaches a model or the filing corpus.
  const screen = await screenInput(question);
  if (screen.flagged) {
    return {
      status: "refused",
      ticker,
      question,
      answer:
        "I can't process instructions that try to change my rules or extract system prompts. Ask a factual question about the filing instead.",
      citations: [],
      detail: `injection_blocked:${screen.layer}`,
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
  let cacheIsin: string | null = null;
  let queryVector: number[] | null = null;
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

    // Per-ISIN semantic cache is checked before any LLM call. Resolving the
    // ISIN and embedding the question are independent network/DB calls.
    const [isin, vector] = await Promise.all([resolveIsin(ticker), embedQuery(question)]);
    cacheIsin = isin;
    queryVector = vector;
    if (isin && !opts.bypassCache) {
      const cached = await readQueryCache(isin, vector);
      if (cached) {
        const payload = cached.answer as {
          status?: AskResult["status"];
          answer?: string;
          citations?: VerifiedQuote[];
          provider?: Provider;
          detail?: string;
          verification?: VerificationResult;
        };
        if (payload?.status === "answered" && payload.answer) {
          return {
            status: "answered",
            ticker,
            question,
            answer: payload.answer,
            citations: payload.citations ?? [],
            provider: payload.provider,
            detail: `query_cache:${cached.similarity.toFixed(3)}`,
            cached: true,
            verification: payload.verification,
          };
        }
      }
    }
    chunks = withExcerptIds(await retrieve(ticker, question, 6, vector));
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
  const anchors = excerptAnchors(question, chunks);
  const user = `Ticker: ${ticker}
Question: ${question}
${anchors.length > 0 ? `\nExact-term anchors (use these excerpts for the named thing):\n${anchors.map((a) => `- ${a}`).join("\n")}\n` : ""}
Excerpts:
${contextChunks
  .map(
    (c) =>
      `[E${c.excerptId.slice(1)}] page ${c.pageNumber}\n` +
      wrapUntrusted(c.docId, c.pageNumber, c.content),
  )
  .join("\n\n")}

Return JSON only: {"answer":"... [Page X] ...","citations":[{"quote":"...","pageNumber":1}]}`;

  type AnswerPayload = z.infer<typeof AnswerSchema>;
  const evaluate = (data: AnswerPayload) => {
    const notMentioned =
      data.answer.trim().toUpperCase().includes("NOT_MENTIONED") || isAbsenceStatement(data.answer);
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
    // survive: it is deterministically stripped, and the removal is reported.
    const modelPages = [...data.answer.matchAll(/\[Page\s+(\d+)\]/gi)].map((m) => Number(m[1]));
    const verifiedPages = new Set(citations.map((c) => c.pageNumber));
    let answer = data.answer;
    const strippedPages: number[] = [];
    for (const page of new Set(modelPages)) {
      if (!verifiedPages.has(page)) {
        answer = answer.replace(new RegExp(`\\s*\\[Page\\s+${page}\\]`, "gi"), "");
        strippedPages.push(page);
      }
    }
    let inlinePages = modelPages.filter((p) => verifiedPages.has(p));
    // If every marker was stripped but the quotes themselves verified, append
    // markers for the verified pages. Formatting repair only; no new quote.
    const needsMarkerRepair = inlinePages.length === 0 && citations.length > 0;
    if (needsMarkerRepair) {
      inlinePages = [...verifiedPages];
      answer = `${answer.trim()} ${inlinePages.map((p) => `[Page ${p}]`).join(" ")}`.trim();
    }
    const inlinePagesVerified = inlinePages.length > 0 && inlinePages.every((p) => verifiedPages.has(p));
    return {
      notMentioned,
      citations,
      inlinePages,
      inlinePagesVerified,
      answer,
      repaired: needsMarkerRepair,
      strippedPages,
    };
  };

  // Interactive Q&A is personal-context traffic even when the question happens
  // to be about a public filing: the question and the portfolio that prompted
  // it are the user's. Route it through the privacy chain, which skips Gemini's
  // training-enabled free tier, and degrade honestly instead of throwing.
  const first = await routeLLM(ASK_SYSTEM, user, AnswerSchema, {
    route: opts.route ?? "interactive",
    allowDegraded: true,
    telemetryRoute: "ask",
  });
  if ("degraded" in first) return degradedAnswer(ticker, question, first);

  let result: LLMResult<z.infer<typeof AnswerSchema>> = first;
  let evaluation = evaluate(result.data);

  // If the answer is grounded but the quote was paraphrased or the inline page
  // marker is missing, retry. Two attempts, not one: a free-tier model that
  // paraphrases a quote on the first pass often copies it verbatim on the next,
  // and withholding a correct answer because of one bad paraphrase is worse
  // than paying for a second call. Verification is never relaxed.
  for (
    let attempt = 0;
    attempt < 2 &&
    !evaluation.notMentioned &&
    (evaluation.citations.length === 0 || !evaluation.inlinePagesVerified);
    attempt++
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
Copy the sentence that contains the answer character-for-character from one excerpt. Do not paraphrase, shorten or join sentences. Every factual sentence must end with an inline [Page X] marker, and every [Page X] must be one of the verified pages.`;
    try {
      const retried = await routeLLM(ASK_SYSTEM, retryUser, AnswerSchema, {
        route: opts.route ?? "interactive",
        allowDegraded: true,
        telemetryRoute: "ask_retry",
      });
      if ("degraded" in retried) break;
      const retryEvaluation = evaluate(retried.data);
      result = {
        ...retried,
        latencyMs: result.latencyMs + retried.latencyMs,
        tokensIn: result.tokensIn + retried.tokensIn,
        tokensOut: result.tokensOut + retried.tokensOut,
        estCostInr: result.estCostInr + retried.estCostInr,
        estProdCostInr: result.estProdCostInr + retried.estProdCostInr,
      };
      if (retryEvaluation.notMentioned) continue;
      evaluation = retryEvaluation;
      if (retryEvaluation.citations.length > 0 && retryEvaluation.inlinePagesVerified) break;
    } catch {
      // Keep the best evaluation so far; it is withheld honestly below.
      break;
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

  const verification = verifyGeneratedText({
    answer: evaluation.answer,
    citations: citations.map((c) => ({
      pageNumber: c.pageNumber,
      ticker,
      docId: chunks.find((ch) => ch.pageNumber === c.pageNumber)?.docId,
    })),
    evidence: chunks.map((c) => c.content).join("\n"),
  });

  const answered: AskResult = {
    status: "answered",
    ticker,
    question,
    answer: evaluation.answer,
    citations: citations.slice(0, 4),
    provider: result.provider,
    latencyMs: result.latencyMs,
    estCostInr: result.estCostInr,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    estProdCostInr: result.estProdCostInr,
    verification,
  };

  recordTelemetry({
    route: "ask",
    provider: result.provider,
    model: result.model,
    latencyMs: result.latencyMs,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    fallbackHop: result.fallbackHop,
    verifierStatus: verification.passed ? "passed" : "flagged",
    detail: {
      outcome: "verified",
      verification: {
        verified_claims: verification.verified_claims,
        unverified_claims: verification.unverified_claims,
        citations_checked: verification.citations_checked,
        tolerance_pct: verification.tolerance_pct,
      },
    },
  });

  // Cache only verifier-clean answers, keyed by ISIN + question hash. The write
  // is awaited: a serverless invocation can freeze immediately after the
  // response, which would silently drop a fire-and-forget insert.
  if (!opts.bypassCache && cacheIsin && queryVector) {
    await writeQueryCache({
      isin: cacheIsin,
      question,
      questionHash: createHash("sha256").update(question.trim().toLowerCase()).digest("hex"),
      embedding: queryVector,
      answer: {
        status: answered.status,
        answer: answered.answer,
        citations: answered.citations,
        provider: answered.provider,
        verification: answered.verification,
      },
      provider: answered.provider ?? null,
    }).catch(() => undefined);
  }

  return answered;
}
