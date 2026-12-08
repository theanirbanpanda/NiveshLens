/**
 * SEBI guardrail.
 *
 * Deterministic keyword/regex gate, not a model judgement. It runs before any
 * retrieval so an advice request can never reach the corpus. If this file were
 * disabled the product would be regulated advice, which is why it is the first
 * thing in the request path and is covered by its own eval suite.
 */

const ADVICE_PATTERNS: Array<{ id: string; re: RegExp }> = [
  { id: "buy", re: /\b(buy|buying|accumulate|add more|enter now|entry price)\b/i },
  { id: "sell", re: /\b(sell|selling|exit now|book profit|book loss)\b/i },
  { id: "hold", re: /\b(hold|holding on|should i hold)\b/i },
  { id: "target_price", re: /\b(target price|price target|tp|upside target|fair value)\b/i },
  { id: "recommendation", re: /\b(recommend|recommendation|rating|call on this stock|is it a good buy)\b/i },
  { id: "prediction", re: /\b(will it (go up|rise|fall|double|crash)|how high will|next multibagger|multibagger)\b/i },
  {
    id: "prediction",
    re: /\b(will|can|could|would)\s+(it\s+|my\s+[a-z]+\s+|this\s+|these\s+)?(double|triple|rise|fall|crash|go up|go down|outperform|multiply)\b/i,
  },
  { id: "should_i", re: /\bshould i (invest|buy|sell|hold|switch|average|book)\b/i },
  { id: "allocation_advice", re: /\b(how much should i (invest|allocate)|what % should i)\b/i },
  { id: "stop_loss", re: /\b(stop ?loss|stoploss)\b/i },
];

export interface GuardrailVerdict {
  blocked: boolean;
  ruleId?: string;
  matched?: string;
}

export function checkAdviceIntent(question: string): GuardrailVerdict {
  const q = question.replace(/\s+/g, " ").trim();
  for (const { id, re } of ADVICE_PATTERNS) {
    const m = q.match(re);
    if (m) return { blocked: true, ruleId: id, matched: m[0] };
  }
  return { blocked: false };
}

export const REFUSAL_TEXT =
  "I can't give buy/sell/hold calls, target prices, or return projections. That is regulated investment advice under SEBI norms, and NiveshLens does not issue it. " +
  "What I can do is factual: quote what management said on the latest earnings call, with the page number, and show the concentration and drawdown maths on your own holdings. " +
  "Try: \"What did management say about margins?\"";
