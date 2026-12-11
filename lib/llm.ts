/**
 * Compatibility surface for the model layer.
 *
 * The implementation moved to lib/llmRouter.ts (4-tier privacy-aware router).
 * This file re-exports the names the agents/guardrail/scripts already import, so
 * the router swap is a single-line change per caller rather than a rewrite.
 */
export {
  MODEL_CHAIN,
  AllProvidersFailed,
  callLLMWithFallback,
  callProviderOnce,
  extractJson,
  toGeminiSchema,
  tokenCostInr,
  routeLLM,
  generateStructured,
  degradedResult,
  recordTelemetry,
  breakerSnapshot,
} from "./llmRouter";

export type {
  Provider,
  LLMResult,
  DegradedResult,
  LLMCallOptions,
  PrivacyRoute,
  ModelHop,
} from "./llmRouter";
