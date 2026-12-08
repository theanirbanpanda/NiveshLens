import { z } from "zod";
import { askJson, type CallMeta } from "./llm";
import { getDocument, type DocumentMeta } from "./corpus";
import { retrieve } from "./retrieval";
import { buildExcerpts, verifyQuote, withExcerptIds, type VerifiedQuote } from "./verify";

/**
 * Two agents, one document.
 *
 * Growth Agent  -> what improved (volume, mix, capacity, guidance)
 * Risk Agent    -> what deteriorated (margins, competition, commodity, delays)
 *
 * Both run in parallel against the SAME ticker-restricted corpus and both are
 * subject to the same verbatim-quote verifier. Anything that fails verification
 * is dropped, not softened, and the drop is reported.
 */

const BulletSchema = z.object({
  bullets: z
    .array(
      z.object({
        heading: z.string().min(3).max(60),
        claim: z.string().min(10).max(280),
        quote: z.string().min(40).max(600),
        page: z.number().int().min(1).max(500),
      }),
    )
    .max(8),
});

const GROWTH_SYSTEM = `You extract positive business developments from an Indian earnings-call transcript.

Rules, all mandatory:
1. Use ONLY the numbered excerpts provided. No outside knowledge, no memory of the company.
2. "quote" must be a CONTIGUOUS, VERBATIM fragment copied character-for-character from ONE excerpt.
   - Do not paraphrase, do not fix grammar, do not join two passages, never use "..." or "…".
   - 40-400 characters. It must be findable by a plain text search.
3. "page" must be the page number printed in the header of the excerpt you copied from.
4. "claim" is a neutral one-line restatement of what the quote says. No opinions.
5. Only include items management actually described as improving/growing/expanding.
6. Never output a buy/sell/hold view, a target price or a projection of your own.
7. If the excerpts contain nothing positive and concrete, return {"bullets": []}.`;

const RISK_SYSTEM = `You extract negative or cautionary business developments from an Indian earnings-call transcript.

Rules, all mandatory:
1. Use ONLY the numbered excerpts provided. No outside knowledge, no memory of the company.
2. "quote" must be a CONTIGUOUS, VERBATIM fragment copied character-for-character from ONE excerpt.
   - Do not paraphrase, do not fix grammar, do not join two passages, never use "..." or "…".
   - 40-400 characters. It must be findable by a plain text search.
3. "page" must be the page number printed in the header of the excerpt you copied from.
4. "claim" is a neutral one-line restatement of what the quote says. No opinions.
5. Only include items management described as a pressure, decline, delay, cost increase, competitive threat or uncertainty.
6. Never output a buy/sell/hold view, a target price or a projection of your own.
7. If the excerpts contain nothing negative and concrete, return {"bullets": []}.`;

export interface VerifiedBullet extends VerifiedQuote {
  heading: string;
  claim: string;
}

export interface AgentRun {
  bullets: VerifiedBullet[];
  dropped: Array<{ reason: string; claim: string; quote: string; page: number }>;
  meta: CallMeta | null;
  error?: string;
}

export interface StockBrief {
  ticker: string;
  document: DocumentMeta;
  growth: AgentRun;
  risk: AgentRun;
  generatedAt: string;
  totals: { verified: number; dropped: number; pageMismatches: number };
}

async function runAgent(args: {
  ticker: string;
  system: string;
  query: string;
  k: number;
}): Promise<AgentRun> {
  const chunks = withExcerptIds(await retrieve(args.ticker, args.query, args.k));
  if (chunks.length === 0) {
    return { bullets: [], dropped: [], meta: null, error: "no_chunks_retrieved" };
  }

  const excerptText = buildExcerpts(chunks);
  const user = `Company ticker: ${args.ticker}
Excerpts (each block starts with [E<n>] ticker | page <n> | document title):

${excerptText}

Return JSON only, matching:
{"bullets":[{"heading":"...","claim":"...","quote":"...","page":1}]}`;

  const result = await askJson({ system: args.system, user, schema: BulletSchema, temperature: 0 });
  const bullets: VerifiedBullet[] = [];
  const dropped: AgentRun["dropped"] = [];

  for (const b of result.data.bullets) {
    const verdict = verifyQuote(b.quote, b.page, chunks);
    if (!verdict.ok) {
      dropped.push({ reason: verdict.reason, claim: b.claim, quote: b.quote, page: b.page });
      continue;
    }
    if (bullets.some((x) => x.chunkId === verdict.value.chunkId && x.quote === verdict.value.quote)) continue;
    bullets.push({ heading: b.heading, claim: b.claim, ...verdict.value });
  }

  return { bullets: bullets.slice(0, 4), dropped, meta: result.meta };
}

export async function generateStockBrief(tickerRaw: string): Promise<StockBrief> {
  const ticker = tickerRaw.trim().toUpperCase();
  const document = await getDocument(ticker);
  if (!document) throw new Error(`NOT_INDEXED:${ticker}`);

  const [growth, risk] = await Promise.all([
    runAgent({
      ticker,
      system: GROWTH_SYSTEM,
      query:
        "volume growth market share expansion new capacity new products demand outlook distribution expansion margin improvement guidance positive",
      k: 7,
    }),
    runAgent({
      ticker,
      system: RISK_SYSTEM,
      query:
        "margin pressure decline commodity inflation competitive intensity pricing discount delay risk uncertainty weak demand cost increase",
      k: 7,
    }),
  ]);

  const all = [...growth.bullets, ...risk.bullets];
  return {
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
  };
}
