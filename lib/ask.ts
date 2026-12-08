import { z } from "zod";
import { askJson, type CallMeta } from "./llm";
import { checkAdviceIntent, REFUSAL_TEXT } from "./guardrail";
import { getDocument } from "./corpus";
import { retrieve } from "./retrieval";
import { verifyQuote, withExcerptIds, type VerifiedQuote } from "./verify";

const AnswerSchema = z.object({
  answer: z.string().min(1).max(900),
  citations: z
    .array(z.object({ quote: z.string().min(40).max(600), page: z.number().int().min(1).max(500) }))
    .max(8),
});

const SYSTEM = `You answer questions about an Indian company using ONLY the supplied earnings-call excerpts.

Rules, all mandatory:
1. Every factual sentence must be supported by a citation whose quote is a CONTIGUOUS VERBATIM fragment of an excerpt.
   - Copy character-for-character. Never paraphrase inside "quote", never use "..." or "…", never join passages.
   - 40-400 characters.
2. "page" is the page number printed in the excerpt header.
3. If the excerpts do not contain the answer, return {"answer":"NOT_IN_DOCUMENTS","citations":[]}.
   Do not answer from general knowledge, even if you know the company.
4. No buy/sell/hold, no target price, no forecast, no valuation opinion.
5. Plain English, no jargon. Maximum 120 words.`;

export type AskStatus = "refused" | "answered" | "insufficient" | "not_indexed";

export interface AskResult {
  status: AskStatus;
  ticker: string;
  question: string;
  answer: string;
  citations: VerifiedQuote[];
  meta?: CallMeta;
  detail?: string;
}

export async function askPortfolioQuestion(tickerRaw: string, question: string): Promise<AskResult> {
  const ticker = tickerRaw.trim().toUpperCase();

  const guard = checkAdviceIntent(question);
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

  const doc = await getDocument(ticker).catch(() => null);
  if (!doc) {
    return {
      status: "not_indexed",
      ticker,
      question,
      answer: `No earnings-call document is indexed for ${ticker}, so there is nothing to quote. I will not answer from general knowledge.`,
      citations: [],
    };
  }

  const chunks = withExcerptIds(await retrieve(ticker, question, 8));
  if (chunks.length === 0) {
    return {
      status: "insufficient",
      ticker,
      question,
      answer: "The indexed document has no passage close enough to this question to quote safely.",
      citations: [],
    };
  }

  const user = `Ticker: ${ticker}
Question: ${question}

Excerpts:
${chunks
  .map((c) => `[E${c.excerptId.slice(1)}] page ${c.page}\n"""\n${c.content}\n"""`)
  .join("\n\n")}

Return JSON only: {"answer":"...","citations":[{"quote":"...","page":1}]}`;

  const result = await askJson({ system: SYSTEM, user, schema: AnswerSchema, temperature: 0 });

  if (result.data.answer.trim() === "NOT_IN_DOCUMENTS") {
    return {
      status: "insufficient",
      ticker,
      question,
      answer: "That fact is not stated in the indexed earnings call. I can only quote what is in the document.",
      citations: [],
      meta: result.meta,
    };
  }

  const citations: VerifiedQuote[] = [];
  for (const c of result.data.citations) {
    const verdict = verifyQuote(c.quote, c.page, chunks);
    if (verdict.ok && !citations.some((x) => x.chunkId === verdict.value.chunkId && x.quote === verdict.value.quote)) {
      citations.push(verdict.value);
    }
  }

  if (citations.length === 0) {
    // An answer with no verifiable quote is treated as ungrounded and withheld.
    return {
      status: "insufficient",
      ticker,
      question,
      answer:
        "I found a likely passage but the model's citation did not match the source text exactly, so the answer is withheld rather than shown unverified.",
      citations: [],
      meta: result.meta,
      detail: "citations_failed_verification",
    };
  }

  return {
    status: "answered",
    ticker,
    question,
    answer: result.data.answer,
    citations: citations.slice(0, 4),
    meta: result.meta,
  };
}
