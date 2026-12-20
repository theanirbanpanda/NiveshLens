import { z } from "zod";
import { callLLMWithFallback } from "./llm";
import {
  checkAdviceIntent,
  shouldEscalateToModel,
  REFUSAL_TEXT,
  REFUSAL_SUGGESTIONS,
  type GuardrailVerdict,
} from "./adviceRules";

/**
 * SEBI guardrail.
 *
 * Layer 1 is a deterministic keyword/regex gate in `adviceRules.ts`. It runs
 * before any retrieval, so an obvious advice request can never reach the
 * corpus.
 *
 * Layer 2 is a small LLM intent classifier. It is only called for ambiguous
 * first-person questions that layer 1 let through (for example "I have some
 * spare cash, what would you do?"). The portfolio Ask path does NOT call this
 * layer: it stays fully offline and refuses ambiguous personal-finance
 * questions deterministically.
 */

export { checkAdviceIntent, shouldEscalateToModel, REFUSAL_TEXT, REFUSAL_SUGGESTIONS };
export type { GuardrailVerdict };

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
 * Full guardrail for the legacy stock Ask path: rules first, then a model
 * check only for ambiguous personal questions. If that model check fails, the
 * question is refused (fail closed).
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
