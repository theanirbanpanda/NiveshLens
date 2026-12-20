import { z } from "zod";
import { callLLMWithFallback } from "./llm";

/**
 * SEBI guardrail.
 *
 * Layer 1 is a deterministic keyword/regex gate. It runs before any retrieval,
 * so an obvious advice request can never reach the corpus.
 *
 * Layer 2 is a small LLM intent classifier. It is only called for ambiguous
 * first-person questions that layer 1 let through (for example "I have some
 * spare cash, what would you do?"). It never runs for a normal factual question
 * like "What did management say about target margins?", so factual use of words
 * such as "target" or "sell-side" is not falsely blocked.
 *
 * Both layers are conservative: a personal-finance question that cannot be
 * classified is refused rather than answered.
 */

const ADVICE_PATTERNS: Array<{ id: string; re: RegExp }> = [
  // "sell-side", "sell-through", "sell-off" are analyst/company vocabulary,
  // not instructions to the user, so the negative lookahead keeps them factual.
  { id: "buy", re: /\b(buy|buying|accumulate|add more|enter now|entry price)\b(?![\s-]*(?:side|back|out))/i },
  { id: "sell", re: /\b(sell|selling|exit now|book profit|book loss|offload)\b(?![\s-]*(?:side|through|off|down))/i },
  { id: "hold", re: /\b(should i hold|hold on to|keep holding)\b/i },
  { id: "target_price", re: /\b(target price|price target|fair value|upside target|12[- ]month target)\b/i },
  {
    // Factual rating actions ("credit rating downgrade") are not advice; only
    // recommendation-flavoured uses of "rating" are blocked.
    id: "recommendation",
    re: /\b(recommend|recommendation)\b|\b(?:buy|sell|hold|strong buy|strong sell|accumulate|reduce|outperform|underperform)\s+rating\b|\b(?:give|get|what(?:'s| is)|is there|your)\s+(?:a\s+)?(?:buy|sell|hold)\s+(?:rating|call|view)\b|\b(?:is|are)\s+(?:it|this|that|the\s+(?:stock|share|company|business)|[a-z0-9&-]{2,20})\s+(?:a\s+)?(?:buy|sell|hold)\b|\byour\s+(?:rating|recommendation)\b|\bshould i (?:invest|buy|sell|hold|switch|average|book|put|park|allocate|choose|pick)\b/i,
  },
  {
    // "Raw materials got expensive" is factual; only valuation opinions about
    // a stock/company are blocked. Ambiguous cheap/expensive stock questions
    // are escalated to the model classifier by shouldEscalateToModel().
    id: "valuation",
    re: /\b(undervalued|overvalued)\b|\bworth buying\b|\bworth investing\b|\b(?:good|bad) investment\b|\bvalue buy\b|\b(?:cheap|expensive)\s+(?:stock|shares?|valuation|at these levels|to buy|to invest)\b|\b(?:is|are|looks?|seems?|too|currently|still)\s+(?:it|this|the\s+(?:stock|share|valuation|company|business))\s+(?:cheap|expensive)\b|\b(?:looks?|seems?|too|currently|still)\s+(?:cheap|expensive)\b/i,
  },
  {
    id: "prediction",
    re: /\b(will it (go up|rise|fall|double|crash)|how high will|next multibagger|multibagger)\b/i,
  },
  {
    id: "prediction",
    re: /\b(will|can|could|would)\s+(it\s+|my\s+[a-z]+\s+|this\s+|these\s+)?(double|triple|rise|fall|crash|go up|go down|outperform|multiply)\b/i,
  },
  {
    id: "allocation_advice",
    re: /\b(how much should i (invest|allocate|put)|what % should i|what percentage should i|position size|how many shares should i)\b/i,
  },
  {
    // "If I have ₹1 lakh, should I put it in X or keep cash?"
    id: "capital_choice",
    re: /\b(keep (it in )?cash|stay in cash|or keep cash|put (it|the money)|deploy (it|the money)|park (it|the money))\b/i,
  },
  {
    id: "personal_money",
    re: /\b(i have|i've got|i’ve got|with)\s+₹?\s*[\d,.]+\s*(lakh|lakhs|crore|crores|k)\b/i,
  },
  {
    id: "advice_modal",
    re: /\b(should i|shall i|do you (think|suggest|recommend)|what should i do|is it (a )?good time|time to (buy|sell))\b/i,
  },
  {
    id: "timing",
    re: /\b(right|good|best|perfect) time to (buy|sell|exit|enter|invest|switch|book|accumulate)\b/i,
  },
  {
    // "Is now the right moment to exit TCS?" / "Should I get out of Infosys?"
    id: "exit_advice",
    re: /\b(should|shall|is it|is now)\b[^.?!]{0,40}\b(exit|switch|book (profit|loss)|get out)\b/i,
  },
  { id: "stop_loss", re: /\b(stop ?loss|stoploss)\b/i },
];

export interface GuardrailVerdict {
  blocked: boolean;
  ruleId?: string;
  matched?: string;
  layer: "rules" | "model";
  reason?: string;
}

/** Layer 1 only. Synchronous, deterministic, zero network. */
export function checkAdviceIntent(question: string): GuardrailVerdict {
  const q = question.replace(/\s+/g, " ").trim();
  for (const { id, re } of ADVICE_PATTERNS) {
    const m = q.match(re);
    if (m) return { blocked: true, ruleId: id, matched: m[0], layer: "rules" };
  }
  return { blocked: false, layer: "rules" };
}

/**
 * Only ask the model when the question is personal AND financial AND not a
 * plain "what did management say..." question. This keeps the classifier off
 * the factual path entirely.
 */
export function shouldEscalateToModel(question: string): boolean {
  const q = question.replace(/\s+/g, " ").trim();
  const personal = /\b(i|i'm|i’m|i've|i’ve|my|me|we|our)\b/i.test(q);
  const financial =
    /\b(should|worth|invest|buy|sell|hold|portfolio|cash|lakh|crore|₹|rs\.?|money|allocate|save|retire)\b/i.test(q);
  const plainFactual =
    /^(what|how|when|where|which|who|did|does|do|is|are|was|were|why)\b/i.test(q) &&
    /\b(management|company|transcript|filing|call|quarter|results)\b/i.test(q);

  // Neutral arithmetic/overview requests are not advice. "Summarise my
  // portfolio", "what is my profit?" or "how many stocks do I own?" must not
  // be sent to an advice classifier that can misread them as personal advice.
  const asksForDecision =
    /\b(should|shall|what would you|what do you think|do you think|good time|right time|what to do|what to (buy|sell|invest)|which .* to (buy|sell|invest))\b/i.test(q);
  const neutralPortfolioRequest =
    !asksForDecision &&
    /^(summar|overview|breakdown|snapshot|show|list|tell me|what|how|which|where|when|who|give me|am i|do i|does my|is my|are my)\b/i.test(q) &&
    /\b(portfolio|holding|holdings|stock|stocks|sector|industry|value|worth|invested|investment|profit|loss|return|returns|exposure|weight|allocation|diversif|concentrat|etf|pnl|p&l|gain|performer|position|positions|cost)\b/i.test(q);

  // Only decision/advice language makes a personal-finance question ambiguous.
  // Merely mentioning "my portfolio" or "my profit" is a factual arithmetic ask.
  const decisionLanguage =
    /\b(should|shall|would|could|recommend|suggest|advice|invest|allocate|buy|sell|hold|switch|book|park|deploy|keep cash|good time|right time|worth (buying|investing)|what do you think)\b/i.test(q);
  const valuationContext = /\b(cheap|expensive|undervalued|overvalued)\b/i.test(q);
  const factualCostContext =
    /\b(raw materials?|input costs?|commodity prices?|power costs?|freight costs?)\b|\b(?:got|became|turned)\s+(?:cheaper|expensive|costlier)\b/i.test(q);
  return (
    (personal && financial && decisionLanguage && !neutralPortfolioRequest) ||
    (valuationContext && !factualCostContext)
  ) && !plainFactual;
}

const IntentSchema = z.object({
  advice: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(3).max(200),
});

const INTENT_SYSTEM = `You are a SEBI-compliance classifier for an Indian investing tool.

The tool is allowed to quote company filings. It is NOT allowed to give personalised investment advice:
no buy/sell/hold calls, no target prices, no "is it undervalued", no allocation or position-sizing advice,
no return predictions, no stop-losses.

Classify the user's message:
- advice = true if answering it would require the assistant to make a personal investment decision or judgement.
- advice = false if it asks for factual information from an earnings call, or for portfolio arithmetic.
- Questions about what management said, reported, guided, targeted or discussed are FACTUAL, even if they
  contain words like "target", "sell-side", "buyback" or "cheap".

Return JSON only: {"advice": boolean, "confidence": number between 0 and 1, "reason": "short reason"}`;

/**
 * Full guardrail: rules first, then a model check only for ambiguous personal
 * questions. If that model check fails, the question is refused (fail closed).
 */
export async function evaluateGuardrail(question: string): Promise<GuardrailVerdict> {
  const rule = checkAdviceIntent(question);
  if (rule.blocked) return rule;
  if (!shouldEscalateToModel(question)) return rule;

  try {
    const result = await callLLMWithFallback(INTENT_SYSTEM, `Message: ${question}`, IntentSchema);
    if (result.data.advice && result.data.confidence >= 0.6) {
      return {
        blocked: true,
        ruleId: "model_intent",
        matched: result.data.reason,
        layer: "model",
        reason: `model:${result.provider}:${result.data.confidence.toFixed(2)}`,
      };
    }
    return { blocked: false, layer: "model", reason: `model:${result.provider}:clear` };
  } catch {
    // A personal-finance question we could not classify is refused rather
    // than answered without a compliance check.
    return {
      blocked: true,
      ruleId: "intent_check_unavailable",
      matched: "classifier_unavailable",
      layer: "model",
      reason: "classifier_unavailable",
    };
  }
}

export const REFUSAL_TEXT =
  "I can't give buy/sell/hold calls, target prices, or return projections. That is regulated investment advice under SEBI norms, and NiveshLens does not issue it. " +
  "What I can do is factual: quote what management said on the latest earnings call, with the page number, and show the concentration and drawdown maths on your own holdings. " +
  "Try: \"What did management say about margins?\"";
