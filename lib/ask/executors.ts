import type { QueryPlan, MetricName } from "./planner";
import { parseCount } from "./lexicon";
import { findHoldingsInQuestion } from "./entityLinker";
import {
  formatQty,
  holdingAvgPrice,
  holdingLtp,
  inr,
  pct,
  signedMoney,
} from "./format";
import { citationOf, dedupeCitations, done, insufficient, snippet } from "./result";
import type {
  HoldingFacts,
  PortfolioAnswer,
  PortfolioCitation,
  PortfolioFacts,
  SectorFacts,
} from "./types";

function topRowsText(rows: HoldingFacts[], n: number): string {
  return rows
    .slice(0, n)
    .map((r, i) => `${i + 1}. ${r.symbol} ${inr(r.value)} (${r.weight}%)`)
    .join("; ");
}

function snapshot(question: string, facts: PortfolioFacts): PortfolioAnswer {
  const costLine =
    facts.costCovered > 0
      ? `You have invested ${inr(facts.invested)} and the current value is ${inr(facts.total)}, an unrealised ${signedMoney(facts.pnl)} (${pct(facts.pnlPct)}% on cost).`
      : `Current portfolio value is ${inr(facts.total)}.`;
  const top = topRowsText(facts.rows, 3);
  const sectors = facts.sectors;
  const top2 = facts.rows.slice(0, 2).reduce((s, r) => s + r.value, 0);
  const text =
    `${costLine} The portfolio has ${facts.holdings.length} position${facts.holdings.length === 1 ? "" : "s"} ` +
    `(${facts.equityCount} equity, ${facts.etfCount} ETF${facts.etfCount === 1 ? "" : "s"}); equity value is ${inr(facts.equity)}. ` +
    `Top holdings: ${top || "none"}. ` +
    (sectors[0]
      ? `Largest sector is ${sectors[0].sector} at ${sectors[0].equityPct}% of equity. `
      : "") +
    `Top two holdings are ${pct((top2 / (facts.total || 1)) * 100)}% of portfolio value (HHI ${facts.hhi.toFixed(3)}).`;
  return done(question, "summary", text, {
    entities: facts.rows.slice(0, 3).map((r) => r.upper),
    factsUsed: ["totalValue", "investedValue", "unrealisedPnl", "topHoldings", "sectorExposure", "hhi"],
    explanation:
      "Totals are summed from uploaded current values and invested values; sector shares use equity value only; HHI is the sum of squared position weights.",
  });
}

function performance(question: string, plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer {
  if (facts.byAbs.length === 0) {
    return insufficient(
      question,
      "performance",
      "Your uploaded file does not carry cost or P&L figures, so I cannot rank performers without inventing a number.",
    );
  }
  if (plan.topic === "top_list") {
    const pool = plan.metric === "return" ? facts.byRoi : facts.byAbs;
    const sorted = plan.direction === "low" ? [...pool].reverse() : pool;
    const rows = sorted.slice(0, plan.limit ?? 5);
    const text = rows
      .map((r, i) => {
        const ret = r.pnlPct !== null ? ` (${pct(r.pnlPct)}% on cost)` : "";
        return `${i + 1}. ${r.symbol}: ${signedMoney(r.pnl ?? 0)}${ret}`;
      })
      .join("; ");
    return done(question, "performance", `Your holdings ranked by ${plan.direction === "low" ? "weakest" : "best"} P&L: ${text}.`, {
      entities: rows.map((r) => r.upper),
      factsUsed: ["holdingPnl", "holdingReturn"],
    });
  }
  const bestAbs = facts.byAbs[0];
  const worstAbs = facts.byAbs[facts.byAbs.length - 1];
  const bestPct = facts.byRoi[0];
  const worstPct = facts.byRoi[facts.byRoi.length - 1];
  const fmtPct = (v: number | null) => (v === null ? "—" : `${pct(v)}%`);
  const text =
    `By absolute P&L, your largest gain is ${bestAbs.symbol} at a ${signedMoney(bestAbs.pnl ?? 0)}` +
    (bestAbs.pnlPct !== null ? ` (${pct(bestAbs.pnlPct)}% on cost)` : "") +
    `; the largest drag is ${worstAbs.symbol} at a ${signedMoney(worstAbs.pnl ?? 0)}` +
    (worstAbs.pnlPct !== null ? ` (${pct(worstAbs.pnlPct)}% on cost)` : "") +
    `. By percentage, ${bestPct?.symbol ?? "—"} is best at ${fmtPct(bestPct?.pnlPct ?? null)} and ` +
    `${worstPct?.symbol ?? "—"} is worst at ${fmtPct(worstPct?.pnlPct ?? null)}.`;
  return done(question, "performance", text, {
    entities: [bestAbs.upper, worstAbs.upper],
    factsUsed: ["absolutePnl", "returnOnCost"],
    explanation: "Absolute P&L ranks rupee gains/losses; percentage return divides each holding's P&L by its cost basis.",
  });
}

function metricNumber(row: HoldingFacts, metric: MetricName): number | null {
  const f = row.intel?.fundamentals;
  const latest = f?.quarters?.[f.quarters.length - 1];
  switch (metric) {
    case "value":
      return row.value;
    case "invested":
      return row.cost;
    case "pnl":
      return row.pnl;
    case "return":
      return row.pnlPct;
    case "weight":
      return row.weight;
    case "pe":
      return f?.pe ?? null;
    case "roe":
      return f?.roe ?? null;
    case "roce":
      return f?.roce ?? null;
    case "debt_to_equity":
      return f?.debtToEquity ?? null;
    case "market_cap":
      return f?.marketCapCr ?? null;
    case "promoter":
      return f?.promoter?.latestPct ?? null;
    case "pledge":
      return f?.promoter?.pledgePct ?? null;
    case "sales":
      return latest?.salesCr ?? null;
    case "opm":
      return latest?.opmPct ?? null;
    default:
      return null;
  }
}

function metricLabel(metric: MetricName): string {
  const map: Record<MetricName, string> = {
    value: "current value",
    invested: "invested value",
    pnl: "absolute P&L",
    return: "return on cost",
    weight: "portfolio weight",
    price: "current price",
    avg_price: "average buy price",
    qty: "quantity",
    pe: "P/E",
    roe: "ROE",
    roce: "ROCE",
    debt_to_equity: "debt-to-equity",
    market_cap: "market cap (₹ Cr)",
    promoter: "promoter holding",
    pledge: "promoter pledge",
    sales: "latest quarterly sales (₹ Cr)",
    opm: "latest quarterly OPM",
  };
  return map[metric];
}

function formatMetricValue(metric: MetricName, value: number): string {
  if (metric === "value" || metric === "invested" || metric === "pnl") return inr(value);
  if (metric === "return" || metric === "weight" || metric === "roe" || metric === "roce" || metric === "opm" || metric === "promoter" || metric === "pledge") return `${pct(value)}%`;
  if (metric === "sales" || metric === "market_cap") return `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(value)} Cr`;
  if (metric === "pe" || metric === "debt_to_equity") return `${value}x`;
  return formatQty(value);
}

function holdingMetric(question: string, plan: QueryPlan, row: HoldingFacts): PortfolioAnswer {
  const metric = plan.metric ?? "value";
  const f = row.intel?.fundamentals;
  if (metric === "price") {
    const ltp = holdingLtp(row.holding);
    if (ltp !== null) {
      return done(question, "holding_metric", `${row.symbol} is at ${inr(ltp)} per share in your uploaded holdings.`, {
        entities: [row.upper],
        factsUsed: ["ltp"],
      });
    }
    if (f?.price != null) {
      return done(question, "holding_metric", `${row.symbol}'s cached fundamentals show a price of ${inr(f.price)} (as of ${f.asOf}).`, {
        entities: [row.upper],
        factsUsed: ["cachedPrice"],
      });
    }
    return insufficient(question, "holding_metric", `Your holdings and cached fundamentals do not carry a current price for ${row.symbol}.`, { entities: [row.upper] });
  }
  if (metric === "avg_price") {
    const avg = holdingAvgPrice(row.holding);
    if (avg === null) {
      return insufficient(question, "holding_metric", `Your uploaded file does not carry enough cost and quantity data to compute ${row.symbol}'s average buy price.`, { entities: [row.upper] });
    }
    const qty = typeof row.holding.qty === "number" ? ` across ${formatQty(row.holding.qty)} shares` : "";
    return done(question, "holding_metric", `Your average buy price for ${row.symbol} is ${inr(avg)}${qty}.`, {
      entities: [row.upper],
      factsUsed: ["avgPrice"],
    });
  }
  if (metric === "qty") {
    if (typeof row.holding.qty !== "number") {
      return insufficient(question, "holding_metric", `Your uploaded file does not carry a quantity for ${row.symbol}.`, { entities: [row.upper] });
    }
    return done(question, "holding_metric", `You hold ${formatQty(row.holding.qty)} shares/units of ${row.symbol}${row.holding.qtyLongTerm != null ? `, of which ${formatQty(row.holding.qtyLongTerm)} are long-term` : ""}.`, {
      entities: [row.upper],
      factsUsed: ["qty", "qtyLongTerm"],
    });
  }
  if (metric === "promoter" || metric === "pledge") {
    const p = f?.promoter;
    if (!p) {
      return insufficient(question, "holding_metric", `No cached promoter shareholding data is available for ${row.symbol}.`, { entities: [row.upper] });
    }
    const change = p.changeBps !== null ? `, ${p.changeBps > 0 ? "up" : p.changeBps < 0 ? "down" : "flat"} ${Math.abs(p.changeBps)} bps over four quarters` : "";
    const pledge = p.pledgePct !== null ? `, ${p.pledgePct.toFixed(2)}% pledged` : "";
    return done(question, "holding_metric", `${row.symbol}: promoters hold ${p.latestPct.toFixed(2)}%${change}${pledge}.`, {
      entities: [row.upper],
      factsUsed: ["promoterLatestPct", "promoterChangeBps", "promoterPledgePct"],
    });
  }
  // "Sales and OPM" or "margins and revenue" asks for both latest-quarter metrics.
  if (
    (metric === "sales" || metric === "opm") &&
    /\b(sales|revenue)\b/.test(plan.q) &&
    /\b(opm|operating margin|operating profitability|margin|margins)\b/.test(plan.q)
  ) {
    const q = f?.quarters?.[f.quarters.length - 1];
    if (!q || (q.salesCr === null && q.opmPct === null)) {
      return insufficient(question, "holding_metric", `No cached quarterly sales/OPM data is available for ${row.symbol}.`, { entities: [row.upper] });
    }
    const parts: string[] = [];
    if (q.salesCr !== null) parts.push(`sales of ${formatMetricValue("sales", q.salesCr)}`);
    if (q.opmPct !== null) parts.push(`OPM of ${formatMetricValue("opm", q.opmPct)}`);
    return done(question, "holding_metric", `${row.symbol}'s ${q.label} ${parts.join(" and ")}.`, {
      entities: [row.upper],
      factsUsed: ["sales", "opm"],
      explanation: "Both values come from the latest cached quarterly fundamentals; missing values are omitted.",
    });
  }
  const value = metricNumber(row, metric);
  if (value === null) {
    return insufficient(question, "holding_metric", `No cached ${metricLabel(metric)} data is available for ${row.symbol}, so I will not invent a figure.`, {
      entities: [row.upper],
    });
  }
  const label = metricLabel(metric);
  const context =
    metric === "sales" || metric === "opm"
      ? (() => {
          const q = f?.quarters?.[f.quarters.length - 1];
          return q ? ` for ${q.label}` : "";
        })()
      : "";
  return done(
    question,
    "holding_metric",
    `${row.symbol}'s ${label}${context} is ${formatMetricValue(metric, value)}${metric === "pe" || metric === "debt_to_equity" ? "" : ""}.`,
    {
      entities: [row.upper],
      factsUsed: [metric],
      explanation: "The value comes from the uploaded holding row or the cached stock fundamentals/filing data; no estimate is substituted when absent.",
    },
  );
}

function comparison(question: string, plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer {
  const ents = plan.entities;
  if (ents.length >= 2) {
    const a = ents[0];
    const b = ents[1];
    const fmtPct = (v: number | null) => (v === null ? null : `${pct(v)}%`);
    const describe = (r: HoldingFacts) => {
      const f = r.intel?.fundamentals;
      const fundamentals = [
        f?.pe ? `P/E ${f.pe}x` : null,
        f?.roe != null ? `ROE ${f.roe}%` : null,
        f?.roce != null ? `ROCE ${f.roce}%` : null,
        f?.debtToEquity != null ? `D/E ${f.debtToEquity}` : null,
      ].filter(Boolean);
      const pnlPct = fmtPct(r.pnlPct);
      return (
        `${r.symbol} (${r.sector}${r.isEtf ? ", ETF" : ""}): ${inr(r.value)}, ${r.weight}% of portfolio` +
        (r.cost !== null && r.pnl !== null && pnlPct !== null
          ? `; invested ${inr(r.cost)}; P&L ${signedMoney(r.pnl)} (${pnlPct})`
          : "") +
        (fundamentals.length > 0 ? `; ${fundamentals.join(", ")}` : "")
      );
    };
    const diffs: string[] = [];
    const bigger = a.value >= b.value ? a : b;
    const smaller = a.value >= b.value ? b : a;
    if (smaller.value > 0) {
      const ratio = bigger.value / smaller.value;
      diffs.push(
        ratio >= 1.05
          ? `${bigger.symbol} is about ${ratio.toFixed(1)}x larger by current value`
          : `${a.symbol} and ${b.symbol} are roughly the same size by current value`,
      );
    }
    if (a.pnlPct !== null && b.pnlPct !== null) {
      const gap = a.pnlPct - b.pnlPct;
      diffs.push(
        Math.abs(gap) < 0.05
          ? "their returns on cost are nearly equal"
          : `${(gap > 0 ? a : b).symbol}'s return on cost is ${pct(Math.abs(gap))} percentage points higher`,
      );
    }
    if (a.pnl !== null && b.pnl !== null && Math.abs(a.pnl - b.pnl) >= 1) {
      diffs.push(
        `${(a.pnl > b.pnl ? a : b).symbol} contributes more to portfolio P&L (${inr(Math.max(a.pnl, b.pnl))} vs ${inr(Math.min(a.pnl, b.pnl))})`,
      );
    }
    if (a.sector !== b.sector) diffs.push(`they are in different sectors (${a.sector} vs ${b.sector})`);
    else diffs.push(`both are in ${a.sector}`);
    const fa = a.intel?.fundamentals;
    const fb = b.intel?.fundamentals;
    if (fa?.pe && fb?.pe) diffs.push(`P/E is ${fa.pe}x for ${a.symbol} vs ${fb.pe}x for ${b.symbol}`);
    if (plan.comparisonMetric) {
      const ma = metricNumber(a, plan.comparisonMetric);
      const mb = metricNumber(b, plan.comparisonMetric);
      if (ma !== null && mb !== null) {
        diffs.push(`${metricLabel(plan.comparisonMetric)} is ${formatMetricValue(plan.comparisonMetric, ma)} for ${a.symbol} vs ${formatMetricValue(plan.comparisonMetric, mb)} for ${b.symbol}`);
      }
    }
    const citations: PortfolioCitation[] = [];
    const filingLines: string[] = [];
    for (const r of [a, b]) {
      const ev = r.evidence[0];
      if (!ev) continue;
      citations.push(citationOf(ev));
      filingLines.push(`${r.symbol} filing point (${ev.category ?? ev.tone}): “${snippet(ev.quote, 200)}” [${r.symbol} · Page ${ev.pageNumber}]`);
    }
    return done(
      question,
      "comparison",
      `Comparing ${a.symbol} vs ${b.symbol} from your portfolio (factual comparison, not a buy/sell recommendation): ` +
        `${describe(a)}. ${describe(b)}. Key differences: ${diffs.join("; ")}.` +
        (filingLines.length > 0 ? ` ${filingLines.join(" ")}` : ""),
      {
        citations: dedupeCitations(citations),
        entities: [a.upper, b.upper],
        factsUsed: ["holdingValue", "portfolioWeight", "costBasis", "pnl", "sector", "fundamentals"],
        explanation:
          "Both holdings are compared on uploaded value/cost/P&L and cached fundamentals; the filing point is a verbatim cached quote.",
      },
    );
  }
  if (plan.sectors.length >= 2) {
    const rows = plan.sectors
      .map((s) => facts.sectorByKey.get(s.toUpperCase()))
      .filter((s): s is SectorFacts => Boolean(s));
    if (rows.length >= 2) {
      const [a, b] = rows;
      return done(
        question,
        "comparison",
        `Comparing sectors ${a.sector} vs ${b.sector}: ${a.sector} is ${inr(a.value)} (${a.equityPct}% of equity, ${a.holdings.length} holding${a.holdings.length === 1 ? "" : "s"}) and ${b.sector} is ${inr(b.value)} (${b.equityPct}% of equity, ${b.holdings.length} holding${b.holdings.length === 1 ? "" : "s"}). This is factual exposure arithmetic, not a recommendation.`,
        { factsUsed: ["sectorValue", "equityWeight"] },
      );
    }
  }
  if (plan.entities.length === 1) {
    const matched = plan.entities[0];
    const asked = plan.unknownNames.filter(
      (t) => !matched.upper.toLowerCase().includes(t.toLowerCase()) && !t.toLowerCase().includes(matched.upper.toLowerCase()),
    );
    const symbols = facts.holdings.map((h) => h.symbol).join(", ") || "none";
    return done(
      question,
      "comparison",
      `I found ${matched.symbol} in your portfolio (${matched.weight}% of portfolio value), but I could not match ${asked.length > 0 ? `"${asked.join(", ")}"` : "the other name"} to a holding. Your holdings are: ${symbols}. ` +
        `Use the ticker or its first few letters so I can compare two holdings.`,
      {
        entities: [matched.upper],
        factsUsed: ["uploadedHoldings"],
        explanation: "A comparison needs two resolvable holdings from the uploaded portfolio.",
      },
    );
  }
  const symbols = facts.holdings.map((h) => h.symbol).join(", ") || "none";
  const asked = plan.unknownNames.length > 0 ? plan.unknownNames : [];
  return done(
    question,
    "comparison",
    `I could not match ${asked.length > 0 ? `"${asked.join(", ")}"` : "both names"} to holdings in your uploaded portfolio. ` +
      `Your holdings are: ${symbols}. Use the ticker or its first few letters, for example "${(facts.rows[0]?.symbol ?? "SYMBOL").slice(0, 5)} vs ${(facts.rows[1]?.symbol ?? "OTHER").slice(0, 4)}".`,
    {
      factsUsed: ["uploadedHoldings"],
      explanation: "Comparison needs at least two resolvable tickers from the uploaded holdings.",
    },
  );
}

export function executeCore(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer | undefined {
  const question = plan.rawQuestion;
  const q = plan.q;
  switch (plan.intent) {
    case "capability":
      return done(
        question,
        "capability",
        `I answer factual questions from your uploaded holdings and cached verified data: portfolio value, invested amount, profit/loss, returns, top holdings, sector and ETF exposure, diversification/HHI, market P/E, promoter activity, taxes, risk flags, macro exposures, scenarios, lock-ins, management promises and quoted filing commentary. I refuse buy/sell/hold calls, target prices and forecasts. Try: "Summarise my portfolio", "What is my IT exposure?", "How diversified am I?", "Compare my top two holdings" or "What did management say about margins?"`,
        { suggestions: ["Summarise my portfolio", "What are my top holdings?", "How diversified am I?"] },
      );
    case "summary":
      return snapshot(question, facts);
    case "value": {
      const costLine =
        facts.costCovered > 0
          ? ` You invested ${inr(facts.invested)}, so the unrealised position is a ${signedMoney(facts.pnl)} (${pct(facts.pnlPct)}% on cost).`
          : "";
      return done(
        question,
        "value",
        `Your portfolio is worth ${inr(facts.total)} across ${facts.holdings.length} position${facts.holdings.length === 1 ? "" : "s"} (${facts.equityCount} equity, ${facts.etfCount} ETF${facts.etfCount === 1 ? "" : "s"}); equity is ${inr(facts.equity)} and ETFs are ${inr(facts.etfValue)}.${costLine} Top holdings: ${topRowsText(facts.rows, 3) || "none"}.`,
        {
          entities: facts.rows.slice(0, 3).map((r) => r.upper),
          factsUsed: ["totalValue", "equityValue", "investedValue", "pnl"],
          explanation: "Current value is summed from uploaded holdings; invested value and unrealised P&L come from the uploaded cost/P&L columns.",
        },
      );
    }
    case "invested": {
      if (facts.costCovered === 0) {
        return insufficient(question, "invested", "Your uploaded file does not carry invested value or cost basis, so I cannot compute how much you invested without inventing a number.");
      }
      return done(
        question,
        "invested",
        `You have invested ${inr(facts.invested)} across ${facts.costCovered} holding${facts.costCovered === 1 ? "" : "s"}. Current value is ${inr(facts.total)}, so unrealised P&L is a ${signedMoney(facts.pnl)} (${pct(facts.pnlPct)}% on cost).`,
        { factsUsed: ["investedValue", "totalValue", "pnl"], explanation: "Invested value is summed across holdings with cost data; P&L is current value minus invested value." },
      );
    }
    case "pnl": {
      if (facts.costCovered === 0) {
        return insufficient(question, "pnl", "Your uploaded file does not carry invested value or P&L, so I cannot compute that without inventing a number.");
      }
      const best = facts.byAbs[0];
      const worst = facts.byAbs[facts.byAbs.length - 1];
      return done(
        question,
        "pnl",
        `Your portfolio is at a ${signedMoney(facts.pnl)} on ${inr(facts.invested)} invested (${pct(facts.pnlPct)}%). Current value is ${inr(facts.total)}.` +
          (best && worst
            ? ` ${best.symbol} is the largest absolute gain at a ${signedMoney(best.pnl ?? 0)}; ${worst.symbol} is the largest drag at a ${signedMoney(worst.pnl ?? 0)}.`
            : ""),
        {
          entities: best && worst ? [best.upper, worst.upper] : undefined,
          factsUsed: ["investedValue", "unrealisedPnl", "returnOnCost", "absolutePnl"],
          explanation: "Unrealised P&L is current value minus uploaded invested value; the contributor ranking sorts absolute rupee P&L.",
        },
      );
    }
    case "count": {
      if (/\b(etfs?|exchange traded)\b/.test(q) && !/\b(stocks?|equity|holdings?|positions?)\b/.test(q)) {
        return done(question, "count", `You hold ${facts.etfCount} ETF${facts.etfCount === 1 ? "" : "s"} worth ${inr(facts.etfValue)} (${pct((facts.etfValue / (facts.total || 1)) * 100)}% of portfolio value).`, { factsUsed: ["etfCount", "etfValue"] });
      }
      return done(
        question,
        "count",
        `You hold ${facts.holdings.length} position${facts.holdings.length === 1 ? "" : "s"}: ${facts.equityCount} equity stock${facts.equityCount === 1 ? "" : "s"} and ${facts.etfCount} ETF${facts.etfCount === 1 ? "" : "s"}. Total portfolio value is ${inr(facts.total)}.`,
        { factsUsed: ["holdingsCount", "equityCount", "etfCount", "totalValue"], explanation: "Positions are counted from the uploaded rows; ETFs are separated using the uploaded instrument type." },
      );
    }
    case "etf": {
      const etfs = facts.etfs;
      return done(
        question,
        "etf",
        etfs.length === 0
          ? "You have no ETF positions in this portfolio."
          : `You hold ${etfs.length} ETF position${etfs.length === 1 ? "" : "s"} worth ${inr(facts.etfValue)}, ${pct((facts.etfValue / (facts.total || 1)) * 100)}% of portfolio value: ${etfs.map((r) => `${r.symbol} ${inr(r.value)}`).join("; ")}.`,
        {
          entities: etfs.map((r) => r.upper),
          factsUsed: ["etfCount", "etfValue", "totalValue"],
        },
      );
    }
    case "holdings_list": {
      if (facts.rows.length === 0) return insufficient(question, "holdings_list", "No holdings are present in the uploaded portfolio.");
      const wantsAll = plan.topic === "all" || /\ball\b|\blist\b/.test(q);
      const n = wantsAll && !/\btop\s+\d+/.test(q) ? Math.min(facts.rows.length, 20) : plan.limit ?? parseCount(q, 5);
      const rows = plan.direction === "low" ? [...facts.rows].reverse() : facts.rows;
      const shown = rows.slice(0, n);
      const shownCount = Math.min(n, rows.length);
      const label = plan.direction === "low"
        ? `Your smallest ${shownCount} holding${shownCount === 1 ? "" : "s"} by current value`
        : wantsAll
          ? "Your holdings by current value"
          : `Your top ${shownCount} holding${shownCount === 1 ? "" : "s"} by current value`;
      const omitted = plan.direction === "low"
        ? `${rows.length - n} larger position${rows.length - n === 1 ? "" : "s"} omitted.`
        : `${rows.length - n} smaller position${rows.length - n === 1 ? "" : "s"} omitted.`;
      const text =
        `${label}: ` +
        `${shown.map((r, i) => `${i + 1}. ${r.symbol} ${inr(r.value)} (${r.weight}%)`).join("; ")}. ` +
        `Total portfolio value is ${inr(facts.total)}` +
        (rows.length > n ? `; ${omitted}` : ".");
      return done(question, "holdings_list", text, {
        entities: shown.map((r) => r.upper),
        factsUsed: ["holdingValue", "portfolioWeight"],
        explanation: "Holdings are sorted by current value; weights divide each position by total portfolio value.",
      });
    }
    case "holding_detail": {
      const r = plan.entities[0];
      if (!r) break;
      const avg = holdingAvgPrice(r.holding);
      const text =
        `${r.symbol} is ${r.weight}% of your portfolio at ${inr(r.value)}, your #${r.rank} holding by value.` +
        (r.cost !== null && r.pnl !== null
          ? ` You invested ${inr(r.cost)}; unrealised P&L is a ${signedMoney(r.pnl)} (${pct((r.pnl / (r.cost || 1)) * 100)}% on cost).`
          : "") +
        (r.holding.qty != null
          ? ` You hold ${formatQty(r.holding.qty)} shares/units${avg !== null ? ` (average buy price ${inr(avg)})` : ""}.`
          : "") +
        ` Sector: ${r.sector}${r.isEtf ? " (ETF)" : ""}.`;
      return done(question, "holding_detail", text, {
        entities: [r.upper],
        factsUsed: ["holdingValue", "portfolioWeight", "costBasis", "pnl", "qty", "sector"],
        explanation: "All figures are read from that holding row in your uploaded portfolio.",
      });
    }
    case "holding_metric": {
      const r = plan.entities[0];
      if (!r) break;
      return holdingMetric(question, plan, r);
    }
    case "holding_not_found": {
      const target = plan.targetName ?? "That holding";
      return done(
        question,
        "holding_not_found",
        `${target} does not appear in your uploaded holdings, so its portfolio weight is 0%. Check the symbol or upload a fresh holdings file if you expected it in the portfolio.`,
        { factsUsed: ["uploadedHoldings"], explanation: "The named ticker/company was not matched to any row in the uploaded holdings." },
      );
    }
    case "comparison":
      return comparison(question, plan, facts);
    case "sector_exposure": {
      const names = plan.sectors;
      if (names.length === 0) break;
      const parts: string[] = [];
      for (const name of names) {
        const row = facts.sectorByKey.get(name.toUpperCase());
        if (row) {
          parts.push(
            `${row.sector} is ${row.equityPct}% of your equity holdings, worth ${inr(row.value)} across ${row.holdings.length} holding${row.holdings.length === 1 ? "" : "s"} (${row.holdings.map((r) => r.symbol).join(", ")})`,
          );
        } else {
          parts.push(`${name} is 0% of your equity holdings; no holding in that sector appears in your uploaded portfolio`);
        }
      }
      return done(question, "sector_exposure", `${parts.join(". ")}. Sector percentages exclude ETFs.`, {
        entities: names.flatMap((n) => facts.sectorByKey.get(n.toUpperCase())?.holdings.map((r) => r.upper) ?? []),
        factsUsed: ["sectorValue", "equityValue", "sectorHoldings"],
        explanation: "Sector value is the sum of current values of non-ETF holdings tagged with that sector; the percentage divides by total equity value.",
      });
    }
    case "sector_summary": {
      if (facts.sectors.length === 0) {
        return insufficient(question, "sector_summary", "There are no equity sectors in your uploaded holdings.");
      }
      const list = facts.sectors.slice(0, 5);
      const text =
        `Your largest sector is ${list[0].sector} at ${inr(list[0].value)}, or ${list[0].equityPct}% of equity holdings. ` +
        list
          .slice(1)
          .map((s) => `${s.sector} is ${s.equityPct}% of equity`)
          .join("; ") +
        ". Sector percentages exclude ETFs.";
      return done(question, "sector_summary", text.replace(/ \. /g, ". "), {
        entities: list.flatMap((s) => s.holdings.map((r) => r.upper)),
        factsUsed: ["sectorValue", "equityValue"],
        explanation: "Sector values are summed from non-ETF holdings; percentages use total equity value.",
      });
    }
    case "sector_pnl": {
      const sectors = plan.sectors.length > 0
        ? plan.sectors
            .map((s) => facts.sectorByKey.get(s.toUpperCase()))
            .filter((s): s is SectorFacts => Boolean(s))
        : [...facts.sectors];
      const withPnl = sectors.filter((s) => s.pnl !== null);
      if (withPnl.length === 0) {
        return insufficient(question, "sector_pnl", "Your uploaded file does not carry cost/P&L figures for these sectors.");
      }
      const sorted = [...withPnl].sort((a, b) => (b.pnl ?? 0) - (a.pnl ?? 0));
      const text = sorted
        .slice(0, 5)
        .map((s) => `${s.sector}: ${signedMoney(s.pnl ?? 0)} (${s.pnlPct !== null ? `${pct(s.pnlPct)}% on cost` : "return unavailable"})`)
        .join("; ");
      return done(question, "sector_pnl", `Sector P&L from your uploaded holdings: ${text}.`, {
        factsUsed: ["sectorPnl", "sectorCost"],
        explanation: "Each sector's P&L is the sum of its holdings' uploaded P&L; sectors with unknown cost are excluded.",
      });
    }
    case "filter_profit_loss": {
      if (facts.withPnl.length === 0) {
        return insufficient(question, "filter_profit_loss", "Your uploaded file does not carry P&L figures, so I cannot filter profit/loss holdings without inventing a number.");
      }
      let selected: HoldingFacts[];
      if (plan.filter === "loss_threshold") {
        const threshold = plan.thresholdPct ?? 20;
        selected = facts.withPnl.filter((r) => r.pnlPct !== null && r.pnlPct <= -threshold).sort((a, b) => (a.pnlPct ?? 0) - (b.pnlPct ?? 0));
        const text =
          selected.length === 0
            ? `None of your holdings with cost data is down ${threshold}% or more.`
            : `${selected.length} holding${selected.length === 1 ? "" : "s"} ${selected.length === 1 ? "is" : "are"} down at least ${threshold}%: ` +
              selected.slice(0, plan.limit ?? 10).map((r) => `${r.symbol} ${pct(r.pnlPct ?? 0)}% (${signedMoney(r.pnl ?? 0)})`).join("; ") + ".";
        return done(question, "filter_profit_loss", text, {
          entities: selected.map((r) => r.upper),
          factsUsed: ["holdingPnl", "holdingReturn"],
        });
      }
      const pool = plan.filter === "profit" ? facts.withPnl.filter((r) => (r.pnl ?? 0) > 0) : facts.withPnl.filter((r) => (r.pnl ?? 0) < 0);
      const sorted = [...pool].sort((a, b) => Math.abs(b.pnl ?? 0) - Math.abs(a.pnl ?? 0));
      const shown = sorted.slice(0, plan.limit ?? 10);
      const label = plan.filter === "profit" ? "profit-making" : "loss-making";
      const totalPnl = pool.reduce((s, r) => s + (r.pnl ?? 0), 0);
      const text =
        pool.length === 0
          ? `None of your holdings with cost data is ${label}.`
          : `You have ${pool.length} ${label} holding${pool.length === 1 ? "" : "s"} with a combined ${signedMoney(totalPnl)}: ` +
            shown.map((r) => `${r.symbol} ${signedMoney(r.pnl ?? 0)}${r.pnlPct !== null ? ` (${pct(r.pnlPct)}%)` : ""}`).join("; ") +
            (sorted.length > shown.length ? `; ${sorted.length - shown.length} more omitted.` : ".");
      return done(question, "filter_profit_loss", text, {
        entities: shown.map((r) => r.upper),
        factsUsed: ["holdingPnl", "holdingReturn"],
        explanation: "Holdings are filtered by the sign of uploaded unrealised P&L and sorted by absolute rupee P&L.",
      });
    }
    case "performance":
      return performance(question, plan, facts);
    case "ranking_metric": {
      const metric = plan.metric ?? "value";
      const rows = facts.rows
        .map((r) => ({ r, v: metricNumber(r, metric) }))
        .filter((x): x is { r: HoldingFacts; v: number } => x.v !== null);
      if (rows.length === 0) {
        return insufficient(question, "ranking_metric", `No cached ${metricLabel(metric)} data is available for your holdings, so I cannot rank them.`);
      }
      rows.sort((a, b) => (plan.direction === "low" ? a.v - b.v : b.v - a.v) || b.r.value - a.r.value);
      const shown = rows.slice(0, plan.limit ?? 1);
      const text = shown
        .map((x, i) => `${i + 1}. ${x.r.symbol}: ${formatMetricValue(metric, x.v)}`)
        .join("; ");
      return done(question, "ranking_metric", `Ranked by ${metricLabel(metric)} (${plan.direction === "low" ? "lowest first" : "highest first"}), covering ${rows.length} holding${rows.length === 1 ? "" : "s"}: ${text}.`, {
        entities: shown.map((x) => x.r.upper),
        factsUsed: [metric],
        explanation: "Only holdings with cached data for that metric are ranked; missing values are excluded rather than estimated.",
      });
    }
    case "fundamental_aggregate": {
      const metric = plan.metric ?? "pe";
      const rows = facts.rows
        .filter((r) => !r.isEtf)
        .map((r) => ({ r, v: metricNumber(r, metric) }))
        .filter((x): x is { r: HoldingFacts; v: number } => x.v !== null && x.v > 0);
      if (rows.length === 0) {
        return insufficient(question, "fundamental_aggregate", `No cached ${metricLabel(metric)} data is available for your equity holdings, so I will not show an unsupported aggregate.`);
      }
      const weight = rows.reduce((s, x) => s + x.r.value, 0);
      const avg = rows.reduce((s, x) => s + x.v * x.r.value, 0) / (weight || 1);
      const coverage = facts.equity > 0 ? pct((weight / facts.equity) * 100) : 0;
      const text =
        metric === "sales" || metric === "market_cap"
          ? `Across ${rows.length} holding${rows.length === 1 ? "" : "s"} covering ${coverage}% of equity value, the latest reported ${metricLabel(metric)} sums to ${formatMetricValue(metric, rows.reduce((s, x) => s + x.v, 0))}.`
          : `Your value-weighted portfolio ${metricLabel(metric)} is ${formatMetricValue(metric, avg)}, covering ${coverage}% of equity value across ${rows.length} holding${rows.length === 1 ? "" : "s"}.`;
      return done(question, "fundamental_aggregate", text, {
        entities: rows.map((x) => x.r.upper),
        factsUsed: [metric, "equityValue"],
        explanation: "Cached reported values are weighted by each holding's current value; holdings without data are excluded and coverage is shown.",
      });
    }
    case "diversification": {
      const top1 = facts.rows[0];
      const top2 = facts.rows.slice(0, 2).reduce((s, r) => s + r.value, 0);
      const text =
        `Your top holding ${top1?.symbol ?? "—"} is ${pct(((top1?.value ?? 0) / (facts.total || 1)) * 100)}% of portfolio value; the top two are ${pct((top2 / (facts.total || 1)) * 100)}%. ` +
        (facts.sectors[0] ? `The largest sector, ${facts.sectors[0].sector}, is ${facts.sectors[0].equityPct}% of equity. ` : "") +
        `The Herfindahl-Hirschman index across all holdings is ${facts.hhi.toFixed(3)} (0–1; higher is more concentrated), which is ${facts.concentrationBand}. Effective number of equal-sized holdings: ${facts.effectiveN.toFixed(2)}.`;
      return done(question, "diversification", text, {
        entities: facts.rows.slice(0, 2).map((r) => r.upper),
        factsUsed: ["hhi", "top1Weight", "top2Weight", "sectorExposure"],
        explanation: "HHI is the sum of squared holding weights over total portfolio value; top-two share sums the two largest positions.",
      });
    }
    case "pe": {
      if (!facts.weightedPe) {
        return insufficient(question, "pe", "No P/E data is cached for enough of your equity holdings, so I will not show a weighted P/E that would be misleading.");
      }
      const { pe, coveragePct } = facts.weightedPe;
      const premium = pct(((pe - 22) / 22) * 100);
      return done(
        question,
        "pe",
        `Your value-weighted portfolio P/E is ${pe}x across holdings covering ${coveragePct}% of equity value. Against a stated Nifty reference of 22x, that is ${premium}% ${pe >= 22 ? "above" : "below"}. This is arithmetic, not a valuation call.`,
        {
          factsUsed: ["weightedPe", "coveragePct"],
          explanation: "Each covered holding's cached trailing P/E is weighted by its current value and divided by covered equity value; uncovered holdings are excluded and coverage is shown.",
        },
      );
    }
    case "promoter": {
      const rows = plan.entities.length > 0 ? plan.entities : facts.rows.filter((r) => !r.isEtf);
      type PromoterData = NonNullable<NonNullable<HoldingFacts["intel"]>["fundamentals"]>["promoter"];
      const flagged = rows
        .map((r) => ({ r, p: r.intel?.fundamentals?.promoter ?? null }))
        .filter((x): x is { r: HoldingFacts; p: NonNullable<PromoterData> } => Boolean(x.p));
      if (flagged.length === 0) {
        return insufficient(question, "promoter", "No cached promoter shareholding data is available for your indexed holdings.");
      }
      const issues = flagged.filter((x) => (x.p.changeBps !== null && x.p.changeBps <= -25) || (x.p.pledgePct ?? 0) > 0);
      if (issues.length === 0) {
        return done(
          question,
          "promoter",
          "No promoter selling of 25 bps or more and no promoter pledge was found in the cached shareholding data for your indexed holdings.",
          {
            entities: flagged.map((x) => x.r.upper),
            factsUsed: ["promoterChangeBps", "promoterPledgePct"],
            explanation: "Cached four-quarter promoter holding changes are checked against a 25 bps selling threshold and any non-zero pledge.",
          },
        );
      }
      const text = issues
        .map(
          ({ r, p }) =>
            `${r.symbol}: promoters hold ${p.latestPct.toFixed(2)}%` +
            (p.changeBps !== null && p.changeBps !== 0
              ? `, ${p.changeBps > 0 ? "up" : "down"} ${Math.abs(p.changeBps)} bps over four quarters`
              : "") +
            (p.pledgePct !== null && p.pledgePct > 0 ? `, ${p.pledgePct.toFixed(2)}% pledged` : ", no pledge reported"),
        )
        .join(". ");
      return done(question, "promoter", `${text}.`, {
        entities: issues.map((x) => x.r.upper),
        factsUsed: ["promoterLatestPct", "promoterChangeBps", "promoterPledgePct"],
      });
    }
    case "coverage": {
      return done(
        question,
        "coverage",
        `Of ${facts.equityCount} equity holdings, ${facts.indexedCount} have cached stock data and ${facts.fundamentalsCount} have cached fundamentals. Weighted P/E coverage is ${facts.weightedPe?.coveragePct ?? 0}% of equity value. Missing holdings are excluded from fundamental aggregates rather than estimated.`,
        { factsUsed: ["indexedCount", "fundamentalsCount", "weightedPeCoverage"], explanation: "Counts are taken from the cached intel map for the uploaded equity symbols." },
      );
    }
    case "clarify": {
      if (plan.topic === "realised") {
        return done(
          question,
          "clarify",
          "Your uploaded holdings snapshot carries current value and cost basis, not a transaction ledger, so I cannot compute realised or booked profit. I can show unrealised P&L on the holdings you still own.",
          {
            factsUsed: ["uploadedHoldings"],
            suggestions: ["What is my overall profit?", "What are my tax-loss harvesting opportunities?"],
          },
        );
      }
      if (plan.topic === "not_in_file") {
        return done(
          question,
          "clarify",
          "Dividend income, cash flows and XIRR are not carried in a holdings snapshot, so I cannot compute them without inventing data. I can answer value, cost basis, unrealised P&L, sector exposure and capital-gains estimates from the fields you uploaded.",
          {
            factsUsed: ["uploadedHoldings"],
            suggestions: ["What is my overall profit?", "What is my portfolio value?", "How much tax would I owe?"],
          },
        );
      }
      const symbols = facts.holdings.map((h) => h.symbol).join(", ") || "none";
      return done(
        question,
        "clarify",
        `I can answer this from your uploaded holdings and cached verified data, but I could not tell which metric or entity you mean. Your holdings are: ${symbols}. Try asking about total value, P&L, a named holding/sector, diversification, tax, risk, macro exposure or a filing quote.`,
        {
          suggestions: ["Summarise my portfolio", "What is my biggest sector?", "What did management say about margins?"],
          factsUsed: ["uploadedHoldings"],
        },
      );
    }
    default:
      return undefined;
  }
  return undefined;
}
