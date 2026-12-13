import { computeContagion, type ContagionHolding, type ContagionResult } from "./contagionEngine";
import { loadRiskGraphs } from "./riskGraph";

/**
 * Loads the citation-locked risk graph for these holdings and runs the
 * deterministic contagion engine. The database round trip lives here so the
 * UI route and the read-only MCP tool share one implementation.
 */
export async function computeContagionForHoldings(
  holdings: ContagionHolding[],
): Promise<ContagionResult> {
  const graphs = await loadRiskGraphs(holdings.map((h) => h.isin).filter(Boolean));
  const edgeMap = new Map(
    [...graphs.values()].map((g) => [g.isin.toUpperCase(), g.edges] as const),
  );
  return computeContagion(holdings, edgeMap);
}
