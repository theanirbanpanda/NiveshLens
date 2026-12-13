import { z } from "zod";
import { instrumentsForHoldings, resolveHoldings, stripBrokerSuffix } from "./instrumentResolver";
import { computeContagionForHoldings } from "./contagionService";
import { loadIpoAccountability } from "./ipoAccountability";
import { loadPromiseLedger } from "./promiseLedgerStore";
import { searchVerifiedFilings } from "./filingSearch";
import { AUDIT_STATUS_LABEL } from "./promiseLedger";
import type { ContagionHolding } from "./contagionEngine";

/**
 * Read-only MCP tools.
 *
 * Every tool is a Postgres read through the same lib/ helpers the UI routes
 * use. No model call, no live crawl, no PDF download, no broker credentials.
 * A ticker that is not indexed returns `status: "unindexed"` immediately.
 */

const HoldingSchema = z.object({
  symbol: z.string().trim().min(1).max(24),
  value_inr: z.number().finite().nonnegative().optional(),
});

const HiddenExposureSchema = z.object({
  holdings: z.array(HoldingSchema).min(1).max(30),
});

const SymbolsSchema = z.object({
  symbols: z.array(z.string().trim().min(1).max(24)).min(1).max(20),
});

const FilingSearchSchema = z.object({
  symbol: z.string().trim().min(1).max(24),
  query: z.string().trim().min(2).max(200),
  limit: z.number().int().min(1).max(8).optional(),
});

export const MCP_TOOLS = [
  {
    name: "get_hidden_exposure",
    description:
      "True economic exposure clusters, shared risk factors and five macro-shock impacts for a small set of holdings. DB-only; marks unindexed symbols.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["holdings"],
      properties: {
        holdings: {
          type: "array",
          minItems: 1,
          maxItems: 30,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["symbol"],
            properties: {
              symbol: { type: "string", minLength: 1, maxLength: 24 },
              value_inr: { type: "number", minimum: 0 },
            },
          },
        },
      },
    },
  },
  {
    name: "get_ipo_accountability",
    description:
      "Reg-32 IPO proceeds utilization, reconciliation status and lock-in unlock dates versus 20-day ADV. DB-only.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["symbols"],
      properties: {
        symbols: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: { type: "string", minLength: 1, maxLength: 24 },
        },
      },
    },
  },
  {
    name: "get_promise_audit",
    description:
      "Management promise ledger with Delivered/Missed/Tracking status and verbatim quarter/page citations. DB-only.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["symbols"],
      properties: {
        symbols: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: { type: "string", minLength: 1, maxLength: 24 },
        },
      },
    },
  },
  {
    name: "search_verified_filings",
    description:
      "Keyword/full-text search over already-indexed filing chunks. Returns verbatim excerpts with document, quarter and page number. No live scrape.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["symbol", "query"],
      properties: {
        symbol: { type: "string", minLength: 1, maxLength: 24 },
        query: { type: "string", minLength: 2, maxLength: 200 },
        limit: { type: "integer", minimum: 1, maximum: 8, default: 5 },
      },
    },
  },
] as const;

export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpToolError";
  }
}

async function resolveSymbols(symbols: string[]) {
  const instruments = await instrumentsForHoldings(
    symbols.map((symbol) => ({ symbol: stripBrokerSuffix(symbol) })),
  );
  return resolveHoldings(
    symbols.map((symbol) => ({ symbol: stripBrokerSuffix(symbol) })),
    instruments,
  );
}

function formatInrLabel(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(value);
}

async function getHiddenExposure(args: unknown) {
  const parsed = HiddenExposureSchema.safeParse(args);
  if (!parsed.success) {
    throw new McpToolError(
      `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    );
  }

  const { holdings: resolved } = await resolveSymbols(parsed.data.holdings.map((h) => h.symbol));
  const unindexed: string[] = [];
  const missingValue: string[] = [];
  const contagionHoldings: ContagionHolding[] = [];

  resolved.forEach((holding, index) => {
    const input = parsed.data.holdings[index];
    if (!holding.instrument) {
      unindexed.push(holding.symbol);
      return;
    }
    if (input.value_inr === undefined) missingValue.push(holding.symbol);
    contagionHoldings.push({
      symbol: holding.symbol,
      isin: holding.isin,
      sector: "UNCLASSIFIED",
      currentValue: input.value_inr ?? 0,
      weightPct: 0,
      isEtf:
        holding.instrument.assetType === "ETF" ||
        /ETF|BEES/i.test(holding.symbol) ||
        /ETF|BEES/i.test(holding.instrument.companyName ?? ""),
    });
  });

  const priced = contagionHoldings.filter((h) => h.currentValue > 0);
  if (priced.length === 0) {
    return {
      status: unindexed.length > 0 ? "partial" : "missing_value",
      currency: "INR",
      format: "en-IN",
      unindexed_symbols: unindexed,
      missing_value_symbols: missingValue,
      note:
        "No value_inr was supplied, so rupee exposure and shock impacts were not computed. Nothing was estimated to fill the gap.",
    };
  }

  const total = priced.reduce((s, h) => s + h.currentValue, 0);
  for (const holding of priced) holding.weightPct = total > 0 ? (holding.currentValue / total) * 100 : 0;

  const result = await computeContagionForHoldings(priced);
  const status = unindexed.length > 0 || missingValue.length > 0 ? "partial" : "ok";

  return {
    status,
    currency: "INR",
    format: "en-IN",
    totals: {
      portfolio_value_inr: result.totals.portfolioValue,
      portfolio_value_label: formatInrLabel(result.totals.portfolioValue),
      covered_value_inr: result.totals.coveredValue,
      covered_pct: result.totals.coveredPct,
      uncovered_value_inr: result.totals.uncoveredValue,
    },
    unindexed_symbols: unindexed,
    missing_value_symbols: missingValue,
    shared_risk_clusters: result.clusters
      .filter((c) => c.stockCount > 1)
      .map((c) => ({
        factor: c.label,
        exposure_inr: c.exposureInr,
        exposure_label: formatInrLabel(c.exposureInr),
        exposure_pct: c.exposurePct,
        stock_count: c.stockCount,
        symbols: c.holdings.map((h) => h.symbol),
      })),
    clusters: result.clusters.map((c) => ({
      factor: c.label,
      exposure_inr: c.exposureInr,
      exposure_pct: c.exposurePct,
      stock_count: c.stockCount,
      holdings: c.holdings,
    })),
    hidden_cross_sector: result.hiddenCrossSector.map((c) => ({
      factor: c.label,
      exposure_inr: c.exposureInr,
      exposure_pct: total > 0 ? (c.exposureInr / total) * 100 : 0,
      broker_sectors: c.brokerSectors,
      symbols: c.symbols,
    })),
    macro_shocks: result.scenarios.map((s) => ({
      id: s.id,
      label: s.label,
      shock: s.shockLabel,
      impact_inr: s.impactInr,
      impact_label: formatInrLabel(s.impactInr),
      impact_pct: s.impactPctOfPortfolio,
      exposed_inr: s.exposedInr,
      net_direction: s.netDirection,
      top_affected: s.affected.slice(0, 5).map((a) => ({
        symbol: a.symbol,
        impact_inr: a.impactInr,
        impact_pct: a.impactPctOfPortfolio,
        polarity: a.polarity,
        factor: a.factorLabel,
        citation: {
          document: a.docId,
          page_number: a.pageNumber,
          quote: a.quote,
        },
      })),
    })),
    uncovered: result.uncovered,
    note:
      "Rupee impacts are position value × a stored, citation-locked edge weight. Unindexed or unpriced symbols are excluded, never estimated.",
  };
}

async function getIpoAccountability(args: unknown) {
  const parsed = SymbolsSchema.safeParse(args);
  if (!parsed.success) {
    throw new McpToolError(
      `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    );
  }

  const { holdings: resolved } = await resolveSymbols(parsed.data.symbols);
  const unindexed: string[] = [];
  const byIsin = new Map<string, string>();
  const holdings: Array<{ symbol: string; isin: string; currentValue: number }> = [];

  for (const h of resolved) {
    if (!h.instrument) {
      unindexed.push(h.symbol);
      continue;
    }
    byIsin.set(h.isin, h.symbol);
    holdings.push({ symbol: h.symbol, isin: h.isin, currentValue: 0 });
  }

  if (holdings.length === 0) {
    return {
      status: "unindexed",
      unindexed_symbols: unindexed,
      note: "None of these symbols resolved to an instrument master ISIN. No IPO record was queried or fabricated.",
    };
  }

  const payload = await loadIpoAccountability(holdings);

  return {
    status: unindexed.length > 0 ? "partial" : "ok",
    as_of: payload.asOf,
    unindexed_symbols: unindexed,
    utilization: payload.utilization.map((u) => ({
      symbol: byIsin.get(u.isin) ?? u.isin,
      isin: u.isin,
      fiscal_period: u.fiscalPeriod,
      object: u.objectName,
      original_allocation_cr: u.originalAllocationCr,
      revised_allocation_cr: u.revisedAllocationCr,
      utilized_cumulative_cr: u.utilizedCumulativeCr,
      unutilized_cr: u.unutilizedCr,
      deviation_flag: u.deviationFlag,
      monitoring_agency_remarks: u.monitoringAgencyRemarks,
      source_document: u.sourceDocId,
      money_unit: "INR crore",
    })),
    reconciliation: payload.utilizationChecks.map((c) => ({
      symbol: byIsin.get(c.isin) ?? c.isin,
      isin: c.isin,
      fiscal_period: c.fiscalPeriod,
      source_document: c.sourceDocId,
      status: c.allReconciled
        ? "reconciled"
        : c.checkedRows === 0
          ? "unchecked"
          : "does_not_reconcile",
      reconciled_rows: c.reconciledRows,
      checked_rows: c.checkedRows,
      tolerance_pct: c.tolerancePct,
      totals: c.totals,
    })),
    lockins: payload.overhang.events.map((e) => ({
      symbol: byIsin.get(e.isin) ?? e.isin,
      isin: e.isin,
      unlock_date: e.unlockDate,
      unlock_type: e.unlockType,
      status: e.status,
      days_until: e.daysUntil,
      unlocking_shares: e.unlockingShares,
      equity_pct: e.equityPct,
      price_inr: e.price,
      unlock_value_inr: e.unlockValueInr,
      adv_20d: e.adv20d,
      overhang_trading_days: e.overhangTradingDays,
      date_source: e.dateSource,
      source_note: e.sourceNote ?? null,
      source_url: e.sourceUrl ?? null,
    })),
    upcoming_90d: {
      count: payload.overhang.upcoming90.count,
      unlock_value_inr: payload.overhang.upcoming90.valueInr,
      portfolio_pct: null,
    },
    max_overhang_trading_days: payload.overhang.maxOverhangTradingDays,
    empty_states: payload.emptyStates,
    note:
      "Portfolio-relative percentages are omitted because this tool receives symbols, not position values. Unlock values and ADV ratios are computed from stored prices/volumes.",
  };
}

async function getPromiseAudit(args: unknown) {
  const parsed = SymbolsSchema.safeParse(args);
  if (!parsed.success) {
    throw new McpToolError(
      `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    );
  }

  const { holdings: resolved } = await resolveSymbols(parsed.data.symbols);
  const unindexed: string[] = [];
  const holdings: Array<{ symbol: string; isin: string }> = [];
  for (const h of resolved) {
    if (!h.instrument) {
      unindexed.push(h.symbol);
      continue;
    }
    holdings.push({ symbol: h.symbol, isin: h.isin });
  }

  if (holdings.length === 0) {
    return {
      status: "unindexed",
      unindexed_symbols: unindexed,
      groups: [],
      empty_state: "None of these symbols resolved to an instrument master ISIN.",
    };
  }

  const payload = await loadPromiseLedger(holdings);

  return {
    status: unindexed.length > 0 ? "partial" : "ok",
    unindexed_symbols: unindexed,
    totals: payload.totals,
    groups: payload.groups.map((g) => ({
      symbol: g.symbol,
      isin: g.isin,
      hard_count: g.hardCount,
      soft_count: g.softCount,
      tracking_label: g.trackingLabel,
      counts: {
        delivered: g.counts.delivered,
        missed: g.counts.missed,
        tracking: g.counts.pending,
        slipped: g.counts.timeline_slipped,
        revised_down: g.counts.revised_down,
        quietly_dropped: g.counts.quietly_dropped,
      },
      promises: g.promises.map((p) => ({
        metric: p.metric,
        target: p.targetValueOrMilestone,
        target_period: p.targetPeriod,
        commitment_type: p.commitmentType,
        status: AUDIT_STATUS_LABEL[p.auditStatus],
        status_code: p.auditStatus,
        delta_pct: p.auditDeltaPct,
        citation: {
          quarter: p.fiscalPeriod,
          document: p.docId,
          page_number: p.pageNumber,
          quote: p.verbatimQuote,
        },
        evidence:
          p.auditEvidenceQuote === null
            ? null
            : {
                quote: p.auditEvidenceQuote,
                document: p.auditEvidenceDocId,
                page_number: p.auditEvidencePageNumber,
              },
      })),
    })),
    labels: payload.labels,
    empty_state: payload.emptyState,
  };
}

async function searchFilings(args: unknown) {
  const parsed = FilingSearchSchema.safeParse(args);
  if (!parsed.success) {
    throw new McpToolError(
      `Invalid input: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    );
  }
  return searchVerifiedFilings({
    symbol: parsed.data.symbol,
    query: parsed.data.query,
    limit: parsed.data.limit ?? 5,
  });
}

export async function callMcpTool(name: string, args: unknown): Promise<unknown> {
  switch (name) {
    case "get_hidden_exposure":
      return getHiddenExposure(args);
    case "get_ipo_accountability":
      return getIpoAccountability(args);
    case "get_promise_audit":
      return getPromiseAudit(args);
    case "search_verified_filings":
      return searchFilings(args);
    default:
      throw new McpToolError(`Unknown tool: ${name}`);
  }
}
