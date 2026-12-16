import type { IntelSummary } from "./stockIntel";
import type { PromiseLedgerPayload, PromiseLedgerGroup } from "./promiseLedgerStore";
import type { IpoAccountabilityPayload } from "./ipoAccountability";
import type { PromiseRecord } from "./promiseLedger";
import type { HealthFlag, HealthResponse } from "./uiTypes";

/**
 * Deterministic three-bucket earnings flags.
 *
 * Every flag is a rule over data that already exists in Postgres: quote-verified
 * brief bullets, the audited promise ledger, cached fundamentals, Reg-32
 * proceeds rows and the exchange surveillance list. No model runs here, so the
 * same portfolio always produces the same flags, and no flag can appear without
 * a filing, a stored number or an exchange list behind it.
 */

export interface HealthHoldingInput {
  symbol: string;
  isin: string;
  sector: string;
  currentValue: number;
  weightPct: number;
  isEtf: boolean;
}

export interface HealthSurveillanceRow {
  symbol: string;
  isin: string;
  currentValue: number;
  weightPct: number;
  category: string;
  reason: "ASM/GSM" | "T2T series" | "ASM/GSM + T2T";
}

export interface BuildHealthArgs {
  holdings: HealthHoldingInput[];
  intel: Map<string, IntelSummary>;
  ledger: PromiseLedgerPayload | null;
  ipo: IpoAccountabilityPayload | null;
  surveillance: HealthSurveillanceRow[];
}

const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

const NIFTY_PE = 22;

function sentence(text: string): string {
  const clean = text.trim();
  if (!clean) return "";
  return /[.!?]$/.test(clean) ? clean : `${clean}.`;
}

function position(h: HealthHoldingInput): string {
  return `This position is ${h.weightPct.toFixed(2)}% of your portfolio (${inr.format(h.currentValue)}).`;
}

function sourceFor(summary: IntelSummary | undefined, quarter: string | null): string {
  const title = summary?.brief?.document.title ?? "";
  const kind = /presentation|investor deck|earnings presentation/i.test(title) ? "Presentation" : "Concall";
  return quarter ? `${kind} · ${quarter}` : kind;
}

interface MarginTrend {
  latestPct: number;
  peakPct: number;
  peakLabel: string;
  latestLabel: string;
  deltaBps: number;
}

function marginTrend(summary: IntelSummary | undefined): MarginTrend | null {
  const quarters = (summary?.fundamentals?.quarters ?? []).filter(
    (q) => q.opmPct !== null && q.opmPct !== undefined && Number.isFinite(q.opmPct),
  );
  if (quarters.length < 2) return null;
  const latest = quarters[quarters.length - 1];
  const prior = quarters.slice(0, -1);
  const peak = prior.reduce((best, q) => ((q.opmPct as number) > (best.opmPct as number) ? q : best), prior[0]);
  return {
    latestPct: latest.opmPct as number,
    peakPct: peak.opmPct as number,
    peakLabel: peak.label,
    latestLabel: latest.label,
    deltaBps: Math.round(((latest.opmPct as number) - (peak.opmPct as number)) * 100),
  };
}

/** Turn a promise's target into a short, neutral clause for the summary. */
function promiseClause(p: PromiseRecord): string {
  const target = p.targetValueOrMilestone.replace(/\s+/g, " ").trim();
  const due = p.targetPeriod ? ` by ${p.targetPeriod}` : "";
  return `${p.metric} (${target}${due})`;
}

function groupPromises(ledger: PromiseLedgerPayload | null): Map<string, PromiseLedgerGroup> {
  const map = new Map<string, PromiseLedgerGroup>();
  for (const group of ledger?.groups ?? []) {
    map.set(group.symbol.toUpperCase(), group);
    map.set(group.isin.toUpperCase(), group);
  }
  return map;
}

export function buildPortfolioHealth(args: BuildHealthArgs): HealthResponse {
  const equity = args.holdings.filter((h) => !h.isEtf && h.currentValue > 0);
  const promises = groupPromises(args.ledger);
  const surveillance = new Map<string, HealthSurveillanceRow>();
  for (const row of args.surveillance) {
    if (row.symbol) surveillance.set(row.symbol.toUpperCase(), row);
    if (row.isin) surveillance.set(row.isin.toUpperCase(), row);
  }

  // Latest Reg-32 check per ISIN. The loader returns newest fiscal period first,
  // so the first row seen for an ISIN is the latest monitoring report.
  const latestChecks = new Map<
    string,
    IpoAccountabilityPayload["utilizationChecks"][number]
  >();
  for (const check of args.ipo?.utilizationChecks ?? []) {
    const key = check.isin.toUpperCase();
    if (!latestChecks.has(key)) latestChecks.set(key, check);
  }

  const flags: HealthFlag[] = [];
  const seen = new Set<string>();

  function push(
    holding: HealthHoldingInput,
    company: string,
    bucket: HealthFlag["bucket"],
    code: string,
    headline: string,
    summary: string,
    sourceLabel: string,
    quote: string | null = null,
    page: number | null = null,
    sourceUrl: string | null = null,
  ) {
    const dedupe = `${holding.symbol.toUpperCase()}:${code}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    flags.push({
      id: dedupe,
      bucket,
      ticker: holding.symbol.toUpperCase(),
      company,
      code,
      headline,
      summary,
      sourceLabel,
      verbatimQuote: quote && quote.trim() ? quote.trim() : null,
      page,
      sourceUrl,
      weightPct: Math.round(holding.weightPct * 100) / 100,
      exposureInr: Math.round(holding.currentValue * 100) / 100,
    });
  }

  for (const h of equity) {
    const symbol = h.symbol.toUpperCase();
    const intel: IntelSummary | undefined = args.intel.get(symbol);
    const company = intel?.company?.trim() || h.symbol;
    const quarter = intel?.quarter ?? intel?.brief?.document.quarter ?? null;
    const source = sourceFor(intel, quarter);
    const documentUrl = intel?.brief?.document.sourceUrl ?? null;
    const trend = marginTrend(intel);

    // ---- exchange surveillance -------------------------------------------
    const surv =
      surveillance.get(symbol) ?? (h.isin ? surveillance.get(h.isin.toUpperCase()) : undefined);
    if (surv) {
      const isT2tOnly = surv.reason === "T2T series";
      push(
        h,
        company,
        "red",
        "surveillance",
        isT2tOnly ? "Trades only in T2T series" : "On the exchange ASM list",
        `${h.symbol} sits in ${surv.category} per the exchange instrument master. ${position(h)}`,
        "Exchange Surveillance",
      );
    }

    // ---- promise ledger ---------------------------------------------------
    const group = promises.get(symbol) ?? (h.isin ? promises.get(h.isin.toUpperCase()) : undefined);
    if (group) {
      // Only hard commitments carry a negative verdict into the flags. A hedged
      // aspiration is already softened by the auditor, and surfacing it here
      // would overstate what management actually promised.
      const hard = group.promises.filter((p) => p.commitmentType === "hard_commitment");
      const hardMisses = hard.filter((p) => p.auditStatus === "missed");
      const dropped = hard.filter((p) => p.auditStatus === "quietly_dropped");
      const slipped = hard.filter((p) => p.auditStatus === "timeline_slipped");
      const revised = hard.filter((p) => p.auditStatus === "revised_down");

      if (hardMisses.length > 0) {
        const first = hardMisses[0];
        push(
          h,
          company,
          "red",
          "promise_missed",
          hardMisses.length === 1 ? "A hard commitment was missed" : `${hardMisses.length} hard commitments missed`,
          `The auditor records ${hardMisses
            .slice(0, 2)
            .map((p) =>
              p.auditDeltaPct !== null
                ? `${promiseClause(p)}, ${Math.abs(p.auditDeltaPct).toFixed(1)}% below target`
                : `${promiseClause(p)}, with no delivery language in the next filing`,
            )
            .join("; ")}. ${position(h)}`,
          `Concall · ${first.fiscalPeriod}`,
          first.verbatimQuote,
          first.pageNumber,
          documentUrl,
        );
      }

      if (dropped.length > 0) {
        const first = dropped[0];
        push(
          h,
          company,
          "watch",
          "promise_unmentioned",
          "A commitment went unmentioned",
          `${promiseClause(first)} was not mentioned again in the next filing reviewed by the auditor. That is an absence of evidence, not proof of abandonment. ${position(h)}`,
          `Concall · ${first.fiscalPeriod}`,
          first.verbatimQuote,
          first.pageNumber,
          documentUrl,
        );
      }

      if (slipped.length > 0) {
        const first = slipped[0];
        push(
          h,
          company,
          "watch",
          "timeline_slipped",
          "A stated timeline slipped",
          `${promiseClause(first)} moved later or softened in the following filing. ${position(h)}`,
          `Concall · ${first.fiscalPeriod}`,
          first.verbatimQuote,
          first.pageNumber,
          documentUrl,
        );
      }

      if (revised.length > 0) {
        const first = revised[0];
        push(
          h,
          company,
          "watch",
          "guidance_revised_down",
          "Guidance revised below target",
          `A newer filing explicitly lowered ${promiseClause(first)}. ${position(h)}`,
          `Concall · ${first.fiscalPeriod}`,
          first.verbatimQuote,
          first.pageNumber,
          documentUrl,
        );
      }
    }

    // ---- promoter pledge --------------------------------------------------
    const promoter = intel?.fundamentals?.promoter;
    if (promoter && promoter.pledgePct !== null && promoter.pledgePct > 0) {
      const high = promoter.pledgePct >= 5;
      push(
        h,
        company,
        high ? "red" : "watch",
        high ? "promoter_pledge_high" : "promoter_pledge",
        high ? "Promoter pledge is elevated" : "Promoter pledge on the books",
        `${promoter.pledgePct.toFixed(2)}% of the promoter's holding is pledged as loan collateral, against a promoter stake of ${promoter.latestPct.toFixed(2)}%. ${position(h)}`,
        "Screener · shareholding",
      );
    }

    // ---- reported operating margin ---------------------------------------
    // The direction is fixed here; the row is emitted after the verified
    // bullets so a quote-backed margin bullet wins over the Screener series.
    const marginState: "red" | "watch" | "green" | null = trend
      ? trend.deltaBps <= -300
        ? "red"
        : trend.deltaBps <= -100
          ? "watch"
          : trend.deltaBps >= 100
            ? "green"
            : null
      : null;

    // ---- valuation --------------------------------------------------------
    const pe = intel?.fundamentals?.pe;
    if (pe !== null && pe !== undefined && Number.isFinite(pe) && pe >= 50) {
      const premium = Math.round(((pe - NIFTY_PE) / NIFTY_PE) * 100);
      push(
        h,
        company,
        "watch",
        "valuation",
        `Trades at ${pe.toFixed(1)}x earnings`,
        `The trailing P/E is ${pe.toFixed(1)}x, ${premium}% above the ${NIFTY_PE}x Nifty reference used elsewhere in this app. That is arithmetic on reported earnings, not a valuation call. ${position(h)}`,
        "Screener · valuation",
      );
    }

    // ---- idle IPO proceeds ------------------------------------------------
    const check = latestChecks.get(h.isin.toUpperCase());
    const idlePct = check?.totals.unutilizedPct ?? null;
    if (check && idlePct !== null && idlePct >= 20 && check.totals.unutilizedCr > 0) {
      push(
        h,
        company,
        "watch",
        "idle_ipo_proceeds",
        idlePct >= 50 ? "Most IPO cash is unspent" : "Part of IPO cash is unspent",
        `₹${check.totals.unutilizedCr.toLocaleString("en-IN")} Cr of the ₹${check.totals.originalCr.toLocaleString("en-IN")} Cr raised (${idlePct.toFixed(1)}%) is still unutilised in the ${check.fiscalPeriod} Reg-32 report. ${position(h)}`,
        "SEBI Filing",
      );
    }

    // ---- verified brief bullets ------------------------------------------
    for (const bullet of intel?.brief?.risk.bullets ?? []) {
      const category = bullet.category;
      if (category === "Margins & costs") {
        if (marginState === "red" || marginState === "watch") continue;
        push(
          h,
          company,
          "watch",
          "input_cost",
          "Input costs pressuring margins",
          `${sentence(bullet.claim)} ${position(h)}`,
          source,
          bullet.quote,
          bullet.pageNumber,
          bullet.sourceUrl || documentUrl,
        );
      } else if (category === "Execution & delays") {
        const capacity = /demand|capacity|unrealized|shortfall/i.test(`${bullet.heading} ${bullet.claim}`);
        push(
          h,
          company,
          "red",
          capacity ? "demand_capacity" : "execution_delay",
          capacity ? "Demand exceeds production capacity" : "Execution slipped this quarter",
          `${sentence(bullet.claim)} ${position(h)}`,
          source,
          bullet.quote,
          bullet.pageNumber,
          bullet.sourceUrl || documentUrl,
        );
      } else if (category === "Demand & growth") {
        push(
          h,
          company,
          "watch",
          "demand_slow",
          "Demand growth is slowing",
          `${sentence(bullet.claim)} ${position(h)}`,
          source,
          bullet.quote,
          bullet.pageNumber,
          bullet.sourceUrl || documentUrl,
        );
      } else if (category === "Competition & pricing") {
        push(
          h,
          company,
          "watch",
          "pricing_pressure",
          "Competitive pricing pressure flagged",
          `${sentence(bullet.claim)} ${position(h)}`,
          source,
          bullet.quote,
          bullet.pageNumber,
          bullet.sourceUrl || documentUrl,
        );
      } else if (category === "Regulation & approvals") {
        push(
          h,
          company,
          "watch",
          "regulatory",
          "A regulatory approval is pending",
          `${sentence(bullet.claim)} ${position(h)}`,
          source,
          bullet.quote,
          bullet.pageNumber,
          bullet.sourceUrl || documentUrl,
        );
      } else if (category === "Capital allocation") {
        push(
          h,
          company,
          "watch",
          "capital_allocation",
          "Capital allocation under review",
          `${sentence(bullet.claim)} ${position(h)}`,
          source,
          bullet.quote,
          bullet.pageNumber,
          bullet.sourceUrl || documentUrl,
        );
      } else if (category === "Balance sheet") {
        push(
          h,
          company,
          "watch",
          "balance_sheet_risk",
          "Balance sheet under pressure",
          `${sentence(bullet.claim)} ${position(h)}`,
          source,
          bullet.quote,
          bullet.pageNumber,
          bullet.sourceUrl || documentUrl,
        );
      }
    }

    for (const bullet of intel?.brief?.growth.bullets ?? []) {
      const category = bullet.category;
      const text = `${bullet.heading} ${bullet.claim}`;
      if (category === "Other" || category === "Regulation & approvals" || category === "People & leadership") {
        continue;
      }
      let code = "demand_growth";
      let headline = "Demand grew this quarter";
      if (/debt|repay|deleverag/i.test(text)) {
        code = "debt_reduction";
        headline = "Debt reduced this quarter";
      } else if (/order (book|inflow|intake)|order inflow/i.test(text)) {
        code = "order_book";
        headline = "Order book grew this quarter";
      } else if (/capacity|plant|facility|commission|trial production/i.test(text)) {
        code = "capacity_expansion";
        headline = "Capacity expanded this quarter";
      } else if (/margin|ebitda|opm|profitab/i.test(text) || category === "Margins & costs") {
        code = "margin_expansion";
        headline = "Margins expanded this quarter";
      } else if (/market share|grew faster|outpaced|leadership/i.test(text) || category === "Competition & pricing") {
        code = "share_gains";
        headline = "Market share kept expanding";
      } else if (/free cash|cash flow|cash generation/i.test(text) || category === "Capital allocation") {
        code = "cash_generation";
        headline = "Cash generation improved this quarter";
      } else if (category === "Execution & delays") {
        code = "execution_progress";
        headline = "Execution progressed this quarter";
      }
      push(
        h,
        company,
        "green",
        code,
        headline,
        `${sentence(bullet.claim)} ${position(h)}`,
        source,
        bullet.quote,
        bullet.pageNumber,
        bullet.sourceUrl || documentUrl,
      );
    }

    // Screener margin series, only when no quote-backed margin row already
    // covers this holding.
    if (trend && marginState === "red" && !seen.has(`${symbol}:margin_contraction`)) {
      push(
        h,
        company,
        "red",
        "margin_contraction",
        "Operating margin contracted this quarter",
        `Reported operating margin fell from ${trend.peakPct.toFixed(0)}% in ${trend.peakLabel} to ${trend.latestPct.toFixed(0)}% in ${trend.latestLabel}, ${Math.abs(trend.deltaBps).toLocaleString("en-IN")} bps lower. ${position(h)}`,
        "Screener · reported margins",
      );
    } else if (trend && marginState === "watch" && !seen.has(`${symbol}:margin_soft`)) {
      push(
        h,
        company,
        "watch",
        "margin_soft",
        "Margins softened from their peak",
        `Reported operating margin eased from ${trend.peakPct.toFixed(0)}% in ${trend.peakLabel} to ${trend.latestPct.toFixed(0)}% in ${trend.latestLabel}, ${Math.abs(trend.deltaBps).toLocaleString("en-IN")} bps lower. ${position(h)}`,
        "Screener · reported margins",
      );
    } else if (trend && marginState === "green" && !seen.has(`${symbol}:margin_expansion`)) {
      push(
        h,
        company,
        "green",
        "margin_expansion",
        "Margins expanded this quarter",
        `Reported operating margin rose from ${trend.peakPct.toFixed(0)}% in ${trend.peakLabel} to ${trend.latestPct.toFixed(0)}% in ${trend.latestLabel}, ${trend.deltaBps.toLocaleString("en-IN")} bps higher. ${position(h)}`,
        "Screener · reported margins",
      );
    }
  }

  const byExposure = (a: HealthFlag, b: HealthFlag) => b.exposureInr - a.exposureInr;
  const red = flags.filter((f) => f.bucket === "red").sort(byExposure);
  const watch = flags.filter((f) => f.bucket === "watch").sort(byExposure);
  const green = flags.filter((f) => f.bucket === "green").sort(byExposure);

  const indexed = equity.filter((h) => args.intel.has(h.symbol.toUpperCase()));
  const unindexed = equity
    .filter((h) => !args.intel.has(h.symbol.toUpperCase()))
    .map((h) => h.symbol.toUpperCase());

  return {
    red,
    watch,
    green,
    counts: { red: red.length, watch: watch.length, green: green.length },
    coverage: {
      equityHoldings: equity.length,
      indexedHoldings: indexed.length,
      unindexed,
    },
    emptyState:
      red.length + watch.length + green.length === 0
        ? `No filing-backed flags across ${equity.length} equity holdings yet.${unindexed.length > 0 ? ` ${unindexed.length} holding${unindexed.length === 1 ? " has" : "s have"} no indexed transcript.` : ""}`
        : null,
  };
}

/**
 * Total idle IPO cash across the latest Reg-32 report per company. Used by the
 * management view so the rupee figure and its subtitle come from one place.
 */
export function idleIpoCashCr(ipo: IpoAccountabilityPayload | null): number {
  if (!ipo) return 0;
  const latest = new Map<string, number>();
  for (const check of ipo.utilizationChecks) {
    const key = check.isin.toUpperCase();
    if (!latest.has(key)) latest.set(key, check.totals.unutilizedCr);
  }
  return Math.round([...latest.values()].reduce((s, n) => s + n, 0) * 100) / 100;
}
