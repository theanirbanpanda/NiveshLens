import {
  MACRO_FACTOR_LABELS,
  etfRuleFor,
  factorLabel,
  type MacroFactorId,
} from "./dependencyTaxonomy";
import type { RiskEdge } from "./riskGraph";

/**
 * Zero-LLM contagion and macro-shock engine.
 *
 * Every rupee on screen is portfolio value × a stored edge weight. The model
 * never runs here. Edge weights use management's disclosed mix when the filing
 * states one; otherwise the whole position is treated as exposed and the UI
 * says so. Opposing polarities are preserved, which is why a crude spike can
 * hurt an input-cost taker and help an upstream producer in the same run.
 */

export interface ContagionHolding {
  symbol: string;
  isin: string;
  sector: string;
  currentValue: number;
  weightPct: number;
  isEtf: boolean;
}

export interface EdgeView {
  factorId: MacroFactorId;
  factorLabel: string;
  polarity: RiskEdge["polarity"];
  exposurePct: number | null;
  severity: 1 | 2 | 3;
  quote: string;
  docId: string;
  pageNumber: number;
  dimension: string;
  sourceType: RiskEdge["source_type"];
  /** "disclosed_mix" or "full_position_mix_not_disclosed" */
  basis: "disclosed_mix" | "full_position_mix_not_disclosed" | "deterministic_etf";
}

export interface HoldingExposure {
  symbol: string;
  isin: string;
  sector: string;
  currentValue: number;
  weightPct: number;
  isEtf: boolean;
  edges: EdgeView[];
  covered: boolean;
}

export interface Cluster {
  factorId: MacroFactorId;
  label: string;
  exposureInr: number;
  exposurePct: number;
  stockCount: number;
  holdings: Array<{ symbol: string; exposureInr: number; basis: EdgeView["basis"]; polarity: RiskEdge["polarity"] }>;
}

export interface BrokerSector {
  sector: string;
  exposureInr: number;
  exposurePct: number;
  holdingsCount: number;
}

export interface ScenarioImpact {
  symbol: string;
  isin: string;
  sector: string;
  currentValue: number;
  exposedInr: number;
  impactInr: number;
  impactPctOfPortfolio: number;
  polarity: RiskEdge["polarity"];
  factorId: MacroFactorId;
  factorLabel: string;
  quote: string;
  docId: string;
  pageNumber: number;
  basis: EdgeView["basis"];
}

export interface Scenario {
  id: string;
  label: string;
  shockLabel: string;
  magnitudePct: number;
  factorIds: MacroFactorId[];
  impactInr: number;
  impactPctOfPortfolio: number;
  exposedInr: number;
  netDirection: "loss" | "gain" | "mixed" | "none";
  affected: ScenarioImpact[];
}

export interface ContagionResult {
  totals: { portfolioValue: number; coveredValue: number; coveredPct: number; uncoveredValue: number };
  holdings: HoldingExposure[];
  clusters: Cluster[];
  brokerSectors: BrokerSector[];
  hiddenCrossSector: Array<{
    factorId: MacroFactorId;
    label: string;
    exposureInr: number;
    brokerSectors: string[];
    symbols: string[];
  }>;
  scenarios: Scenario[];
  uncovered: Array<{ symbol: string; isin: string; currentValue: number }>;
  etfBypassed: number;
  timingMs: number;
}

export const SCENARIOS: Array<{
  id: string;
  label: string;
  shockLabel: string;
  magnitudePct: number;
  factorIds: MacroFactorId[];
}> = [
  {
    id: "gold_silver_correction",
    label: "Gold & Silver Correction",
    shockLabel: "−10% bullion",
    magnitudePct: 10,
    factorIds: ["precious_metals_bullion"],
  },
  {
    id: "power_ai_capex_slowdown",
    label: "India Power, Grid & AI Data-Centre Capex Slowdown",
    shockLabel: "−20% capex",
    magnitudePct: 20,
    factorIds: ["india_capex_power_ai_infra", "telecom_digital_ai", "govt_epc_water_infra"],
  },
  {
    id: "export_tariff_shock",
    label: "Global Export / US-EU Tariff Shock",
    shockLabel: "−15% export demand",
    magnitudePct: 15,
    factorIds: ["global_exports_tariffs", "it_services_west_demand"],
  },
  {
    id: "rbi_unsecured_credit",
    label: "RBI Unsecured Retail Credit Tightening / Rate Spike",
    shockLabel: "−12% credit impulse",
    magnitudePct: 12,
    factorIds: ["rbi_unsecured_credit_rates", "financial_services_credit_growth"],
  },
  {
    id: "crude_oil_spike",
    label: "Crude Oil Spike",
    shockLabel: "+15% crude",
    magnitudePct: 15,
    factorIds: ["crude_oil_petrochem"],
  },
];

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Exposure fraction for gross clustering: disclosed mix, else full position. */
function weightForCluster(edge: RiskEdge): number {
  if (edge.exposure_pct_if_disclosed === null) return 1;
  return clamp01(edge.exposure_pct_if_disclosed / 100);
}

function basisFor(edge: RiskEdge): EdgeView["basis"] {
  if (edge.source_type === "deterministic_etf") return "deterministic_etf";
  return edge.exposure_pct_if_disclosed === null
    ? "full_position_mix_not_disclosed"
    : "disclosed_mix";
}

function view(edge: RiskEdge): EdgeView {
  return {
    factorId: edge.factor_id,
    factorLabel: factorLabel(edge.factor_id),
    polarity: edge.polarity,
    exposurePct: edge.exposure_pct_if_disclosed,
    severity: edge.severity,
    quote: edge.verbatim_quote,
    docId: edge.doc_id,
    pageNumber: edge.page_number,
    dimension: edge.dimension,
    sourceType: edge.source_type,
    basis: basisFor(edge),
  };
}

/**
 * Build the ETF edge inline so the engine stays usable without a DB round trip
 * in tests and scripts.
 */
export function deterministicEtfEdges(symbol: string, companyName?: string | null): RiskEdge[] {
  const rule = etfRuleFor(symbol, companyName);
  if (!rule) return [];
  return [
    {
      factor_id: rule.factor,
      polarity: "negative",
      exposure_pct_if_disclosed: 100,
      severity: 3,
      verbatim_quote: `Deterministic ETF rule: ${rule.label} NAV tracks ${MACRO_FACTOR_LABELS[rule.factor]}; a correction in that factor passes through to the fund one-for-one.`,
      doc_id: "DETERMINISTIC:ETF_RULE",
      page_number: 0,
      dimension: "true_economic_theme",
      source_type: "deterministic_etf",
    },
  ];
}

export function computeContagion(
  holdings: ContagionHolding[],
  graphs: Map<string, RiskEdge[]>,
): ContagionResult {
  const started = Date.now();
  const totalValue = holdings.reduce((s, h) => s + h.currentValue, 0);

  const enriched: HoldingExposure[] = holdings.map((h) => {
    const stored = graphs.get(h.isin.toUpperCase()) ?? [];
    const edges = [...stored];
    if (h.isEtf || stored.length === 0) edges.push(...deterministicEtfEdges(h.symbol));
    return {
      symbol: h.symbol,
      isin: h.isin,
      sector: h.sector,
      currentValue: h.currentValue,
      weightPct: h.weightPct,
      isEtf: h.isEtf,
      edges: edges.map(view),
      covered: edges.length > 0,
    };
  });

  const etfBypassed = enriched.filter((h) => h.edges.some((e) => e.sourceType === "deterministic_etf")).length;

  // ── Gross true-economics clusters ────────────────────────────────────────
  const clusterMap = new Map<MacroFactorId, Cluster>();
  for (const h of enriched) {
    const perFactor = new Map<MacroFactorId, number>();
    for (const e of h.edges) {
      const edge = e as EdgeView;
      const weight = edge.exposurePct === null ? 1 : clamp01(edge.exposurePct / 100);
      const prev = perFactor.get(edge.factorId) ?? 0;
      // A holding cannot be more than 100% exposed to one factor; multiple
      // edges on the same factor are alternative evidence, not additive.
      perFactor.set(edge.factorId, Math.min(1, Math.max(prev, weight)));
    }
    for (const [factorId, weight] of perFactor) {
      const exposureInr = h.currentValue * weight;
      const cluster = clusterMap.get(factorId) ?? {
        factorId,
        label: factorLabel(factorId),
        exposureInr: 0,
        exposurePct: 0,
        stockCount: 0,
        holdings: [],
      };
      cluster.exposureInr += exposureInr;
      cluster.stockCount += 1;
      cluster.holdings.push({
        symbol: h.symbol,
        exposureInr,
        basis:
          h.edges.find((e) => e.factorId === factorId)?.basis ?? "full_position_mix_not_disclosed",
        polarity: h.edges.find((e) => e.factorId === factorId)?.polarity ?? "mixed",
      });
      clusterMap.set(factorId, cluster);
    }
  }
  const clusters = [...clusterMap.values()]
    .map((c) => ({
      ...c,
      exposurePct: totalValue > 0 ? (c.exposureInr / totalValue) * 100 : 0,
      holdings: c.holdings.sort((a, b) => b.exposureInr - a.exposureInr),
    }))
    .sort((a, b) => b.exposureInr - a.exposureInr);

  // ── Broker sector tags, for the side-by-side comparison ──────────────────
  const sectorMap = new Map<string, BrokerSector>();
  for (const h of holdings) {
    const sector = h.sector || "UNCLASSIFIED";
    const row = sectorMap.get(sector) ?? {
      sector,
      exposureInr: 0,
      exposurePct: 0,
      holdingsCount: 0,
    };
    row.exposureInr += h.currentValue;
    row.holdingsCount += 1;
    sectorMap.set(sector, row);
  }
  const brokerSectors = [...sectorMap.values()]
    .map((s) => ({
      ...s,
      exposurePct: totalValue > 0 ? (s.exposureInr / totalValue) * 100 : 0,
    }))
    .sort((a, b) => b.exposureInr - a.exposureInr);

  // ── Hidden cross-sector clusters ─────────────────────────────────────────
  const hiddenCrossSector = clusters
    .map((c) => {
      const sectors = new Set(
        c.holdings
          .map((h) => holdings.find((x) => x.symbol === h.symbol)?.sector ?? "UNCLASSIFIED")
          .filter(Boolean),
      );
      return {
        factorId: c.factorId,
        label: c.label,
        exposureInr: c.exposureInr,
        brokerSectors: [...sectors],
        symbols: c.holdings.map((h) => h.symbol),
      };
    })
    .filter((c) => c.brokerSectors.length > 1 && c.symbols.length > 1)
    .sort((a, b) => b.exposureInr - a.exposureInr);

  // ── Five deterministic macro shocks ──────────────────────────────────────
  const scenarios: Scenario[] = SCENARIOS.map((scenario) => {
    const factorSet = new Set(scenario.factorIds);
    const affected: ScenarioImpact[] = [];
    for (const h of enriched) {
      let net = 0;
      let mixed: EdgeView | null = null;
      const weighted: Array<{ edge: EdgeView; signed: number }> = [];
      for (const e of h.edges) {
        const edge = e as EdgeView;
        if (!factorSet.has(edge.factorId)) continue;
        if (edge.polarity === "mixed") {
          mixed = mixed ?? edge;
          continue;
        }
        const weight = edge.exposurePct === null ? 1 : clamp01(edge.exposurePct / 100);
        const sign = edge.polarity === "positive" ? 1 : -1;
        const signed = weight * sign;
        weighted.push({ edge, signed });
        net += signed;
      }
      net = Math.max(-1, Math.min(1, net));
      if (Math.abs(net) < 1e-9) continue;
      // The quote shown must explain the final sign, not merely the largest
      // single edge. Otherwise offsetting exposures can display the wrong side.
      const netSign = net > 0 ? 1 : -1;
      const dominant =
        weighted
          .filter((w) => Math.sign(w.signed) === netSign)
          .sort((a, b) => Math.abs(b.signed) - Math.abs(a.signed))[0]?.edge ??
        weighted.sort((a, b) => Math.abs(b.signed) - Math.abs(a.signed))[0]?.edge ??
        mixed;
      const impactInr = h.currentValue * net * (scenario.magnitudePct / 100);
      if (Math.abs(impactInr) < 0.5) continue;
      affected.push({
        symbol: h.symbol,
        isin: h.isin,
        sector: h.sector,
        currentValue: h.currentValue,
        exposedInr: h.currentValue * Math.abs(net),
        impactInr,
        impactPctOfPortfolio: totalValue > 0 ? (impactInr / totalValue) * 100 : 0,
        polarity: dominant?.polarity ?? "mixed",
        factorId: dominant?.factorId ?? scenario.factorIds[0],
        factorLabel: dominant?.factorLabel ?? factorLabel(scenario.factorIds[0]),
        quote: dominant?.quote ?? "",
        docId: dominant?.docId ?? "",
        pageNumber: dominant?.pageNumber ?? 0,
        basis: dominant?.basis ?? "full_position_mix_not_disclosed",
      });
    }
    const impactInr = affected.reduce((s, a) => s + a.impactInr, 0);
    const losses = affected.filter((a) => a.impactInr < 0).reduce((s, a) => s + a.impactInr, 0);
    const gains = affected.filter((a) => a.impactInr > 0).reduce((s, a) => s + a.impactInr, 0);
    const netDirection: Scenario["netDirection"] =
      affected.length === 0
        ? "none"
        : losses < 0 && gains > 0
          ? "mixed"
          : impactInr < 0
            ? "loss"
            : impactInr > 0
              ? "gain"
              : "none";
    return {
      ...scenario,
      impactInr,
      impactPctOfPortfolio: totalValue > 0 ? (impactInr / totalValue) * 100 : 0,
      exposedInr: affected.reduce((s, a) => s + a.exposedInr, 0),
      netDirection,
      affected: affected.sort((a, b) => Math.abs(b.impactInr) - Math.abs(a.impactInr)),
    };
  });

  const coveredValue = enriched.filter((h) => h.covered).reduce((s, h) => s + h.currentValue, 0);
  return {
    totals: {
      portfolioValue: totalValue,
      coveredValue,
      coveredPct: totalValue > 0 ? (coveredValue / totalValue) * 100 : 0,
      uncoveredValue: totalValue - coveredValue,
    },
    holdings: enriched,
    clusters,
    brokerSectors,
    hiddenCrossSector,
    scenarios,
    uncovered: enriched
      .filter((h) => !h.covered)
      .map((h) => ({ symbol: h.symbol, isin: h.isin, currentValue: h.currentValue })),
    etfBypassed,
    timingMs: Date.now() - started,
  };
}
