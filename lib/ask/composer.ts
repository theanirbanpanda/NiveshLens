import type { IntelSummary } from "../stockIntel";
import { buildFacts } from "./factStore";
import { aggregateThemes } from "./evidence";
import { normalizeQuestion } from "./lexicon";
import { planQuestion } from "./planner";
import { executeCore } from "./executors";
import { executeAdvanced } from "./executorsAdvanced";
import type { AskExtras, Evidence, PortfolioAnswer, PortfolioHolding, ThemeFacts } from "./types";

export interface EngineArgs {
  question: string;
  holdings: PortfolioHolding[];
  intel: Map<string, IntelSummary>;
  evidence: Evidence[];
  themes: ThemeFacts[];
  extras?: AskExtras;
}

/**
 * Pure deterministic Ask engine.
 *
 * Returns null only for a filing question whose answer needs a lookup against
 * indexed filing chunks (the wrapper then runs the deterministic full-text
 * search). Every other portfolio question gets a grounded answer, an honest
 * "insufficient" response, or the guardrail handles refusal before this point.
 */
export function runDeterministicEngine(args: EngineArgs): PortfolioAnswer | null {
  const themes =
    args.themes.length > 0 ? args.themes : aggregateThemes(args.holdings, args.evidence);
  const facts = buildFacts({
    holdings: args.holdings,
    intel: args.intel,
    evidence: args.evidence,
    themes,
    extras: args.extras ?? {},
  });
  const q = normalizeQuestion(args.question);
  const plan = planQuestion({ rawQuestion: args.question, q, facts });
  const core = executeCore(plan, facts);
  if (core) return core;
  const advanced = executeAdvanced(plan, facts);
  if (advanced === undefined) {
    return null;
  }
  return advanced;
}
