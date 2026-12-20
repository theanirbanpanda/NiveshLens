import { computeTax, LTCG_EXEMPTION_INR, type TaxHoldingInput } from "../taxEngine";
import { unlockTypeLabel } from "../reg32Lockin";
import { contentTerms } from "./evidence";
import type { QueryPlan } from "./planner";
import { holdingCost, holdingLtp, holdingPnl, inr, pct, signedMoney } from "./format";
import { citationOf, dedupeCitations, done, insufficient, snippet } from "./result";
import type {
  Evidence,
  HoldingFacts,
  PortfolioAnswer,
  PortfolioCitation,
  PortfolioFacts,
} from "./types";

function filingAnswer(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer | null {
  if (facts.evidence.length === 0) return null;
  let pool = facts.evidence;
  if (plan.entities.length > 0) {
    const wanted = new Set(plan.entities.map((r) => r.upper));
    pool = pool.filter((e) => wanted.has(e.ticker.toUpperCase()));
    if (pool.length === 0) return null;
  }
  const terms = contentTerms(`${plan.q} ${plan.topic ?? ""}`).filter((t) => !/^(say|said|management|company|transcript|filing|filings|quarter)$/.test(t));
  const scored = pool
    .map((e) => {
      const hay = `${e.headline ?? ""} ${e.claim} ${e.quote} ${e.category ?? ""}`.toLowerCase();
      let score = 0;
      if (plan.topicCategory && e.category === plan.topicCategory) score += 10;
      for (const t of terms) if (hay.includes(t)) score += 2;
      if (e.category && plan.topicCategory && e.category.toLowerCase().includes(plan.topicCategory.toLowerCase())) score += 3;
      return { e, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.e.ticker > a.e.ticker ? 1 : -1));
  if (scored.length === 0 && terms.length === 0 && !plan.topicCategory) {
    for (const e of pool.slice(0, 3)) scored.push({ e, score: 1 });
  }
  if (scored.length === 0) return null;
  const picked: Evidence[] = [];
  const seen = new Set<string>();
  for (const x of scored) {
    const key = `${x.e.ticker}:${x.e.pageNumber}:${x.e.quote.slice(0, 60)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(x.e);
    if (picked.length >= 3) break;
  }
  const lines = picked.map((e) => `${e.ticker} (${e.company}) — “${e.quote}” [${e.ticker} · Page ${e.pageNumber}]`);
  const topicLabel = plan.topicCategory ? ` on ${plan.topicCategory.toLowerCase()}` : "";
  return done(
    plan.rawQuestion,
    "filing",
    `From the cached, quote-verified filing material${topicLabel}: ${lines.join(" ")}`,
    {
      citations: dedupeCitations(picked.map(citationOf)),
      entities: [...new Set(picked.map((e) => e.ticker.toUpperCase()))],
      factsUsed: ["verifiedFilingQuote"],
      explanation: "Each quote is copied verbatim from a cached, already verified filing bullet; the page number and ticker come from that verified source chunk.",
      suggestions: ["What did management say about margins?", "What are the biggest shared risks?"],
    },
  );
}

function taxAnswer(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer {
  const question = plan.rawQuestion;
  if (/\bholding period\b/.test(plan.q)) {
    return done(
      question,
      "tax",
      "For listed equity shares and equity-oriented mutual funds/ETFs, long-term means held for more than 12 months; units held 12 months or less are short-term. Other assets such as gold or debt ETFs can have a 24-month threshold. Your uploaded file's long-term quantity field is used to split lots; where that quantity is missing, the estimate treats them as short-term so it stays conservative. General tax information, not advice — confirm with a chartered accountant.",
      {
        factsUsed: ["taxRules", "qtyLongTerm"],
        explanation: "Holding-period classification follows the statutory 12-month rule for listed equity; the estimate uses the uploaded long-term quantity where present.",
        suggestions: ["How much tax would I owe?", "What is my short-term vs long-term gain?"],
      },
    );
  }
  let rows = facts.rows;
  if (plan.entities.length > 0) rows = rows.filter((r) => plan.entities.some((e) => e.upper === r.upper));
  const usable = rows.filter((r) => typeof r.holding.qty === "number" && Number.isFinite(r.holding.qty));
  if (usable.length === 0) {
    return insufficient(
      question,
      "tax",
      "Your uploaded holdings do not include quantity, cost and tenure fields, so I cannot estimate capital-gains tax without inventing an assumption. Re-upload the full broker export with quantity and long-term quantity.",
      { factsUsed: ["uploadedHoldings"] },
    );
  }
  const inputs: TaxHoldingInput[] = usable.map((r) => {
    const h = r.holding;
    const cost = holdingCost(h);
    const pnl = holdingPnl(h);
    return {
      symbol: r.symbol,
      isin: h.isin ?? `${r.upper}-NOISIN`,
      sector: r.sector,
      isEtf: r.isEtf,
      qty: h.qty ?? 0,
      qtyLongTerm: h.qtyLongTerm ?? null,
      investedValue: cost ?? Math.max(0, r.value - (pnl ?? 0)),
      currentValue: r.value,
      pnl: pnl ?? 0,
      ltp: holdingLtp(h) ?? 0,
    };
  });
  const summary = computeTax(inputs);
  const scope = plan.entities.length === 1 ? ` for ${plan.entities[0].symbol}` : "";
  const wantsHarvest = /\b(harvest\w*|tax saving|tax loss|book loss|set[- ]?off)\b/.test(plan.q);
  const parts: string[] = [
    `Estimate, not advice — FY 2026–27 equity capital-gains arithmetic${scope} on ${usable.length} holding${usable.length === 1 ? "" : "s"}.`,
    `Net short-term taxable gain is ${inr(summary.netStcgTaxableInr)} (gross STCG gains ${inr(summary.grossStcgGainsInr)}, short-term losses ${inr(summary.shortTermLossesInr)}).`,
    `Net long-term gain before exemption is ${inr(summary.netLtcgBeforeExemptionInr)}; after the ${inr(LTCG_EXEMPTION_INR)} LTCG exemption, taxable LTCG is ${inr(summary.taxableLtcgInr)} (long-term losses ${inr(summary.longTermLossesInr)}).`,
    `Estimated tax: STCG ${inr(summary.unoffsetStcgTaxInr)} + LTCG ${inr(summary.ltcgTaxInr)} = ${inr(summary.totalEstimatedTaxInr)}.`,
  ];
  if (summary.tenureCoveragePct < 100) {
    parts.push(
      `Lot tenure is known for ${summary.tenureCoveragePct}% of quantity; missing tenure is treated as short-term so the estimate is conservative.`,
    );
  }
  if (wantsHarvest) {
    if (summary.harvestRows.length === 0) {
      parts.push("No harvestable short-term loss was found in these holdings.");
    } else {
      const list = summary.harvestRows
        .slice(0, 5)
        .map((h) => `${h.symbol} ${inr(h.lossInr)} loss, ${inr(h.sttInr)} delivery STT, net saving ${inr(h.netSavingInr)}`)
        .join("; ");
      parts.push(
        `Harvestable short-term losses: ${list}. Total estimated net tax saving after STT is ${inr(summary.netTaxSavingsInr)}.`,
      );
    }
  }
  if (summary.etfFlags.length > 0) {
    parts.push(`Classification note: ${summary.etfFlags.slice(0, 2).map((f) => `${f.symbol} (${f.assetClass})`).join(", ")}.`);
  }
  return done(question, "tax", parts.join(" "), {
    factsUsed: ["taxableStcg", "taxableLtcg", "estimatedTax", "harvestableLoss", "tenureCoverage"],
    explanation:
      "Capital gains are split into long-term and short-term by uploaded long-term quantity, set off under Section 70/71, given the ₹1.25 lakh LTCG exemption, and taxed at 20.8% STCG / 13% LTCG including 4% cess. Harvest savings subtract 0.1% delivery STT.",
    suggestions: ["How much tax would I owe?", "Any tax-loss harvesting opportunities?", "What is my short-term vs long-term gain?"],
  });
}

function riskAnswer(question: string, facts: PortfolioFacts): PortfolioAnswer {
  if (facts.themes.length > 0) {
    const top = facts.themes.slice(0, 3);
    const citations: PortfolioCitation[] = [];
    const parts = top.map((t) => {
      const first = Array.isArray(t.stocks) ? t.stocks[0] : undefined;
      if (first) citations.push(citationOf(first));
      return `${t.label} touches ${t.stockCount} holding${t.stockCount === 1 ? "" : "s"} worth ${inr(t.exposureInr)} (${t.exposurePct}% of portfolio)${first ? `; ${first.ticker} is one example [${first.ticker} · Page ${first.pageNumber}]` : ""}`;
    });
    return done(
      question,
      "risks",
      `${parts.join(". ")}. Exposure is the sum of your current values in the affected holdings, not a forecast.`,
      {
        citations: dedupeCitations(citations),
        factsUsed: ["sharedRiskThemes", "themeExposure"],
        explanation: "Risk themes are grouped from cached verified filing bullets; exposure sums current values of holdings touched by each theme.",
      },
    );
  }
  const health = facts.extras.health;
  const flagged =
    health && Array.isArray(health.red) && Array.isArray(health.watch)
      ? [...health.red, ...health.watch].filter((f) => Boolean(f) && typeof f === "object")
      : [];
  if (flagged.length > 0) {
    const top = flagged.slice(0, 3);
    const citations: PortfolioCitation[] = [];
    const parts = top.map((f) => {
      if (f.verbatimQuote && f.page) {
        citations.push({
          ticker: f.ticker,
          pageNumber: f.page,
          quote: f.verbatimQuote,
          sourceUrl: f.sourceUrl ?? "",
          sourceTitle: f.sourceLabel,
          headline: f.headline,
          category: f.code,
        });
      }
      return `${f.ticker} — ${f.headline}: ${f.summary}${f.verbatimQuote && f.page ? ` [${f.ticker} · Page ${f.page}]` : ""}`;
    });
    return done(question, "risks", parts.join(" "), {
      citations: dedupeCitations(citations),
      entities: [...new Set(top.map((f) => f.ticker))],
      factsUsed: ["healthFlags"],
      explanation: "Flags come from deterministic rules over cached briefs, fundamentals, promise ledger and exchange surveillance; each quote is verbatim.",
    });
  }
  const top1 = facts.rows[0];
  const top2 = facts.rows.slice(0, 2).reduce((s, r) => s + r.value, 0);
  const sectors = facts.sectors;
  return done(
    question,
    "risks",
    `No quote-verified filing red flag is cached yet, but the arithmetic risks are clear: ` +
      `top holding ${top1?.symbol ?? "—"} is ${pct(((top1?.value ?? 0) / (facts.total || 1)) * 100)}% of portfolio value, ` +
      `the top two are ${pct((top2 / (facts.total || 1)) * 100)}%` +
      (sectors[0] ? `, and ${sectors[0].sector} is ${sectors[0].equityPct}% of equity` : "") +
      ` (HHI ${facts.hhi.toFixed(3)}). Open a holding's Deep Dive and scan its filings for quote-backed risk themes.`,
    {
      entities: top1 ? [top1.upper] : undefined,
      factsUsed: ["concentration", "sectorExposure", "hhi"],
      explanation: "With no cached filing red flags, the answer reports concentration arithmetic from the uploaded holdings only.",
      suggestions: ["How diversified am I?", "What is my biggest sector?", "What did management say about margins?"],
    },
  );
}

function scenarioAnswer(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer {
  const question = plan.rawQuestion;
  const c = facts.contagion;
  const terms = contentTerms(plan.q);
  const scenarios = (c && Array.isArray(c.scenarios) ? c.scenarios : []).filter(
    (s) =>
      Boolean(s) &&
      typeof s === "object" &&
      typeof s.impactInr === "number" &&
      typeof s.impactPctOfPortfolio === "number" &&
      typeof s.exposedInr === "number",
  );
  const matches = scenarios
    .map((s) => {
      const hay = `${s.label ?? ""} ${s.shockLabel ?? ""} ${s.id ?? ""} ${Array.isArray(s.factorIds) ? s.factorIds.join(" ") : ""}`.toLowerCase();
      const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
      return { s, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (b.s.impactInr ?? 0) - (a.s.impactInr ?? 0));
  if (matches.length > 0) {
    const s = matches[0].s;
    const citations: PortfolioCitation[] = [];
    const affected = (Array.isArray(s.affected) ? s.affected : [])
      .filter((a) => Boolean(a) && typeof a === "object")
      .slice(0, 3)
      .map((a) => {
      if (a.quote && a.pageNumber) {
        citations.push({
          ticker: a.symbol,
          pageNumber: a.pageNumber,
          quote: a.quote,
          sourceUrl: "",
          sourceTitle: a.docId,
          headline: a.factorLabel,
          category: "Macro scenario",
        });
      }
      return `${a.symbol} ${signedMoney(a.impactInr)} (${a.polarity} ~${inr(a.exposedInr)} exposed)`;
    });
    const direction =
      s.netDirection === "loss"
        ? "an estimated loss"
        : s.netDirection === "gain"
          ? "an estimated gain"
          : s.netDirection === "mixed"
            ? "a mixed impact"
            : "no stored exposure";
    return done(
      question,
      "scenario",
      `Scenario “${s.label}” (${s.shockLabel}): ${direction} of ${inr(Math.abs(s.impactInr))} (${Math.abs(s.impactPctOfPortfolio)}% of portfolio), with ${inr(s.exposedInr)} exposed. Largest affected: ${affected.join("; ") || "none"}. This is deterministic exposure arithmetic from stored edges, not a forecast.`,
      {
        citations: dedupeCitations(citations),
        factsUsed: ["contagionScenario", "exposedValue", "scenarioImpact"],
        explanation: "Impact multiplies stored edge exposure weights (or full position when mix is undisclosed) by the scenario shock; opposing polarities are kept separate.",
      },
    );
  }
  const shock = plan.shockPct ?? 15;
  const dir = plan.shockDirection ?? "down";
  const sign = dir === "up" ? 1 : -1;
  const target = plan.entities[0];
  if (target) {
    const impact = target.value * (shock / 100);
    return done(
      question,
      "scenario",
      `If ${target.symbol} moves ${dir} ${shock}%, that is ${signedMoney(sign * impact)} on your ${inr(target.value)} position (${target.weight}% of portfolio). This is linear arithmetic, not a forecast.`,
      {
        entities: [target.upper],
        factsUsed: ["holdingValue", "shockPct"],
        explanation: "The shock is applied to the current value of the named holding.",
      },
    );
  }
  const sector = plan.sectors.length > 0 ? facts.sectorByKey.get(plan.sectors[0].toUpperCase()) : undefined;
  if (sector) {
    const impact = sector.value * (shock / 100);
    return done(
      question,
      "scenario",
      `If ${sector.sector} moves ${dir} ${shock}%, that is ${signedMoney(sign * impact)} on your ${inr(sector.value)} sector exposure (${sector.equityPct}% of equity). This is linear arithmetic, not a forecast.`,
      {
        factsUsed: ["sectorValue", "shockPct"],
        explanation: "The shock is applied to the current value of the named sector's holdings.",
      },
    );
  }
  const impact = facts.total * (shock / 100);
  const contributors = facts.rows
    .slice(0, 3)
    .map((r) => `${r.symbol} ${signedMoney(sign * r.value * (shock / 100))}`)
    .join("; ");
  return done(
    question,
    "scenario",
    `If your portfolio moves ${dir} ${shock}%, that is ${signedMoney(sign * impact)} on ${inr(facts.total)} (linear arithmetic, not a forecast). Largest contributors: ${contributors || "none"}. This assumes every holding moves by the same percentage.`,
    {
      factsUsed: ["totalValue", "holdingValue", "shockPct"],
      explanation: "The scenario applies the percentage shock uniformly to total current value and each position; it is not a predictive model.",
    },
  );
}

function macroAnswer(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer {
  const c = facts.contagion;
  if (!c) {
    return insufficient(
      plan.rawQuestion,
      "macro",
      "No macro-exposure graph is loaded for your holdings yet. Stored citation-locked exposure edges are required; I will not infer hidden exposures without them.",
      { suggestions: ["What are the biggest shared risks?", "How diversified am I?"] },
    );
  }
  const terms = [
    ...new Set(
      plan.q
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, " ")
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !["what", "which", "have", "exposure", "macro", "factor", "theme", "hidden", "true", "portfolio", "holdings", "stock", "stocks"].includes(t)),
    ),
  ];
  const scored = (Array.isArray(c.clusters) ? c.clusters : [])
    .filter(
      (cl) =>
        Boolean(cl) &&
        typeof cl === "object" &&
        typeof cl.exposureInr === "number" &&
        typeof cl.exposurePct === "number" &&
        typeof cl.stockCount === "number",
    )
    .map((cl) => {
      const hay = `${cl.label ?? ""} ${cl.factorId ?? ""}`.toLowerCase();
      const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
      return { cl, score };
    })
    .sort((a, b) => b.score - a.score || (b.cl.exposureInr ?? 0) - (a.cl.exposureInr ?? 0));
  const matched = scored.filter((x) => x.score > 0);
  if (terms.length > 0 && matched.length === 0) {
    return insufficient(
      plan.rawQuestion,
      "macro",
      `No stored citation-locked macro-exposure edge matches "${plan.q.replace(/[?.!]/g, "").trim()}" for your holdings, so I will not infer one.`,
      { suggestions: ["What are my macro exposures?", "What are the biggest shared risks?"] },
    );
  }
  const picked = (matched.length > 0 ? matched : scored).slice(0, 3).map((x) => x.cl);
  if (picked.length === 0) {
    return insufficient(plan.rawQuestion, "macro", "No stored macro-exposure edges are available for these holdings yet.", {});
  }
  const citations: PortfolioCitation[] = [];
  const contagionHoldings = (Array.isArray(c.holdings) ? c.holdings : []).filter(
    (h) => Boolean(h) && typeof h === "object",
  );
  const lines = picked.map((cl) => {
    const clHoldings = (Array.isArray(cl.holdings) ? cl.holdings : []).filter(
      (h) => Boolean(h) && typeof h === "object",
    );
    const first = clHoldings[0];
    const contagionRow = first ? contagionHoldings.find((h) => h.symbol === first.symbol) : undefined;
    const edges = contagionRow && Array.isArray(contagionRow.edges)
      ? contagionRow.edges.filter((e) => Boolean(e) && typeof e === "object")
      : [];
    const edge = edges.find((e) => e.factorId === cl.factorId);
    if (edge) {
      citations.push({
        ticker: first.symbol,
        pageNumber: edge.pageNumber,
        quote: edge.quote,
        sourceUrl: "",
        sourceTitle: edge.docId,
        headline: edge.factorLabel,
        category: edge.dimension,
      });
    }
    const symbols = clHoldings.slice(0, 3).map((h) => `${h.symbol}${h.polarity === "negative" ? " (−)" : h.polarity === "positive" ? " (+)" : ""}`).join(", ");
    const basisNote = clHoldings.some((h) => h.basis === "full_position_mix_not_disclosed") ? " (full position treated as exposed where management mix is undisclosed)" : "";
    return `${cl.label}: ${inr(cl.exposureInr)} exposure (${cl.exposurePct}% of portfolio) across ${cl.stockCount} holding${cl.stockCount === 1 ? "" : "s"} (${symbols})${basisNote}${edge ? ` [${first.symbol} · Page ${edge.pageNumber}]` : ""}`;
  });
  const hidden = Array.isArray(c.hiddenCrossSector) ? c.hiddenCrossSector[0] : undefined;
  return done(
    plan.rawQuestion,
    "macro",
    `Macro factor exposure from stored citation-locked edges: ${lines.join(". ")}.` +
      (hidden
        ? ` Hidden cross-sector cluster: ${hidden.label} touches ${(Array.isArray(hidden.symbols) ? hidden.symbols : []).join(", ")} (${inr(hidden.exposureInr)}).`
        : "") +
      ` These are exposure sums, not forecasts.`,
    {
      citations: dedupeCitations(citations),
      factsUsed: ["macroExposureClusters", "citationLockedEdges"],
      explanation: "Clusters sum portfolio value multiplied by stored filing edge exposure mix (or full position when undisclosed), keeping positive and negative polarities distinct.",
    },
  );
}

function surveillanceAnswer(question: string, facts: PortfolioFacts): PortfolioAnswer {
  const rows = (Array.isArray(facts.extras.surveillance) ? facts.extras.surveillance : []).filter(
    (r) => Boolean(r) && typeof r === "object" && typeof r.symbol === "string",
  );
  if (rows.length === 0) {
    return done(
      question,
      "surveillance",
      "No exchange surveillance (ASM/GSM or T2T) flag was found for your holdings in the provided data.",
      { factsUsed: ["surveillance"], explanation: "The exchange instrument list supplied with your portfolio had no surveillance rows for these holdings." },
    );
  }
  const matched = planFilterSurveillance(question, rows);
  const shown = (matched.length > 0 ? matched : rows).slice(0, 5);
  const totalInr = (matched.length > 0 ? matched : rows).reduce((s, r) => s + r.currentValue, 0);
  const totalPct = facts.total > 0 ? pct((totalInr / facts.total) * 100) : 0;
  const text =
    `Exchange surveillance exposure: ${inr(totalInr)} (${totalPct}% of portfolio) across ${(matched.length > 0 ? matched : rows).length} holding${(matched.length > 0 ? matched : rows).length === 1 ? "" : "s"}. ` +
    shown.map((r) => `${r.symbol} — ${r.reason} (${r.category}), ${inr(r.currentValue)} (${pct(r.weightPct)}% of portfolio)`).join("; ") +
    ".";
  return done(question, "surveillance", text, {
    entities: shown.map((r) => r.symbol.toUpperCase()),
    factsUsed: ["surveillanceRows", "holdingValue"],
    explanation: "Rows come from the exchange instrument-master surveillance list attached to the portfolio; percentages use uploaded current values.",
  });
}

function planFilterSurveillance<T extends { symbol: string }>(question: string, rows: T[]): T[] {
  const q = question.toLowerCase();
  return rows.filter((r) => typeof r.symbol === "string" && q.includes(r.symbol.toLowerCase()));
}

function promisesAnswer(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer {
  const ledger = facts.promises;
  const ledgerValid =
    Boolean(ledger) &&
    typeof ledger === "object" &&
    Boolean(ledger?.totals) &&
    ["promises", "hard", "soft", "delivered", "pending", "missed", "slipped", "revisedDown", "quietlyDropped"].every(
      (k) => typeof (ledger?.totals as unknown as Record<string, unknown> | undefined)?.[k] === "number",
    ) &&
    Array.isArray(ledger?.groups);
  if (!ledger || !ledgerValid || ledger.totals.promises === 0) {
    return insufficient(
      plan.rawQuestion,
      "promises",
      ledger?.emptyState ?? "No forward-looking management statements are stored for these holdings yet, so there is no promise ledger to audit.",
      { suggestions: ["What are the biggest shared risks?", "What did management say about margins?"] },
    );
  }
  let groups = ledger.groups.filter((g) => g && typeof g === "object" && typeof g.symbol === "string" && Array.isArray(g.promises));
  groups = groups.map((g) => ({
    ...g,
    promises: g.promises.filter((p) => Boolean(p) && typeof p === "object"),
  }));
  if (plan.entities.length > 0) {
    const wanted = new Set(plan.entities.map((r) => r.upper));
    groups = groups.filter(
      (g) => wanted.has(String(g.symbol ?? "").toUpperCase()) || wanted.has(String(g.isin ?? "").toUpperCase()),
    );
    if (groups.length === 0) {
      return insufficient(plan.rawQuestion, "promises", `No tracked management promises were found for ${plan.entities.map((r) => r.symbol).join(", ")} in the stored ledger.`);
    }
  } else {
    groups = groups.filter((g) => g.promises.length > 0);
  }
  const t = ledger.totals;
  const delivery = t.deliveryRatePct === null ? "not yet available (all tracked commitments are pending)" : `${t.deliveryRatePct}%`;
  const issues = groups.flatMap((g) =>
    g.promises
      .filter((p) => ["missed", "timeline_slipped", "revised_down", "quietly_dropped"].includes(p.auditStatus))
      .map((p) => ({ g, p })),
  );
  const citations: PortfolioCitation[] = [];
  const issueText = issues.slice(0, 4).map(({ g, p }) => {
    if (p.verbatimQuote && p.pageNumber > 0) {
      citations.push({
        ticker: g.symbol,
        pageNumber: p.pageNumber,
        quote: p.verbatimQuote,
        sourceUrl: "",
        sourceTitle: `Concall · ${p.fiscalPeriod}`,
        headline: p.metric,
        category: p.auditStatus,
      });
    }
    return `${g.symbol} ${p.metric} (${p.targetValueOrMilestone}${p.targetPeriod ? ` by ${p.targetPeriod}` : ""}) — ${ledger.labels?.[p.auditStatus] ?? p.auditStatus}${p.verbatimQuote ? `: “${snippet(p.verbatimQuote, 220)}” [${g.symbol} · Page ${p.pageNumber}]` : ""}`;
  });
  const head =
    `The promise ledger tracks ${t.promises} management statement${t.promises === 1 ? "" : "s"} (${t.hard} hard commitments, ${t.soft} soft aspirations) across ${groups.length} holding${groups.length === 1 ? "" : "s"}: ${t.delivered} delivered, ${t.pending} pending, ${t.missed} missed, ${t.slipped} timeline slipped, ${t.revisedDown} revised down and ${t.quietlyDropped} not mentioned again. Audited delivery rate: ${delivery}.`;
  return done(
    plan.rawQuestion,
    "promises",
    `${head}${issueText.length > 0 ? ` Points to watch: ${issueText.join("; ")}.` : " No hard commitment was recorded as missed, slipped or dropped."}`,
    {
      citations: dedupeCitations(citations),
      entities: [...new Set(groups.map((g) => g.symbol.toUpperCase()))],
      factsUsed: ["promiseLedger", "auditStatus", "deliveryRate"],
      explanation: "Counts and statuses come from the stored audited promise ledger; each quoted commitment is the verbatim stored statement with its filing page.",
    },
  );
}

function ipoAnswer(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer {
  const ipo = facts.ipo;
  if (!ipo) {
    return insufficient(
      plan.rawQuestion,
      "ipo",
      "No IPO accountability data (lock-in schedule or Reg-32 proceeds utilisation) is loaded for these holdings.",
      { suggestions: ["What are the biggest shared risks?", "What did management say about margins?"] },
    );
  }
  let symbolsFilter: Set<string> | null = null;
  if (plan.entities.length > 0) symbolsFilter = new Set(plan.entities.map((r) => r.upper));
  const overhang = ipo.overhang && typeof ipo.overhang === "object" ? ipo.overhang : ({} as typeof ipo.overhang);
  const events = (Array.isArray(overhang.events) ? overhang.events : [])
    .filter(
      (e) =>
        Boolean(e) &&
        typeof e === "object" &&
        typeof e.unlockDate === "string" &&
        typeof e.daysUntil === "number" &&
        Number.isFinite(e.daysUntil),
    )
    .filter((e) => e.status === "upcoming")
    .filter((e) => !symbolsFilter || symbolsFilter.has(String(ipo.symbolByIsin?.[e.isin] ?? "").toUpperCase()))
    .sort((a, b) => a.daysUntil - b.daysUntil);
  const utilizationChecks = (Array.isArray(ipo.utilizationChecks) ? ipo.utilizationChecks : []).filter(
    (c) =>
      Boolean(c) &&
      typeof c === "object" &&
      Boolean(c.totals) &&
      typeof c.totals.unutilizedCr === "number" &&
      typeof c.totals.originalCr === "number",
  );
  const checksByIsin = new Map<string, (typeof utilizationChecks)[number]>();
  for (const check of utilizationChecks) {
    const key = String(check.isin ?? "").toUpperCase();
    if (key && !checksByIsin.has(key)) checksByIsin.set(key, check);
  }
  const checks = [...checksByIsin.values()].filter((c) => {
    if (!c?.totals) return false;
    if (!symbolsFilter) return true;
    const sym = String(ipo.symbolByIsin?.[c.isin] ?? "").toUpperCase();
    return symbolsFilter.has(sym) || symbolsFilter.has(String(c.isin ?? "").toUpperCase());
  });
  if (events.length === 0 && checks.length === 0) {
    const empty = [ipo.emptyStates?.lockins, ipo.emptyStates?.utilization].filter(Boolean).join(" ");
    return insufficient(plan.rawQuestion, "ipo", empty || "No upcoming lock-in or Reg-32 utilisation rows are stored for these holdings.");
  }
  const parts: string[] = [];
  if (events.length > 0) {
    const evText = events
      .slice(0, 3)
      .map((e) => {
        const sym = ipo.symbolByIsin?.[e.isin] ?? e.isin;
        const val = e.unlockValueInr != null ? `, about ${inr(e.unlockValueInr)}${e.pctOfPortfolio != null ? ` (${e.pctOfPortfolio}% of portfolio)` : ""}` : "";
        return `${sym} ${unlockTypeLabel(e.unlockType ?? "lock-in").toLowerCase()} unlocks ${e.unlockDate} (${e.daysUntil} day${e.daysUntil === 1 ? "" : "s"} away)${val}`;
      })
      .join("; ");
    parts.push(
      `Upcoming lock-in overhang: ${events.length} event${events.length === 1 ? "" : "s"}, ${inr(overhang.upcoming30?.valueInr ?? 0)} within 30 days and ${inr(overhang.upcoming90?.valueInr ?? 0)} within 90 days${overhang.maxOverhangTradingDays != null ? `; estimated ${overhang.maxOverhangTradingDays} trading day${overhang.maxOverhangTradingDays === 1 ? "" : "s"} of ADV at the largest event` : ""}. Nearest: ${evText}.`,
    );
  } else if (ipo.emptyStates?.lockins) {
    parts.push(ipo.emptyStates.lockins);
  }
  if (checks.length > 0) {
    const chText = checks
      .slice(0, 3)
      .map((c) => {
        const sym = ipo.symbolByIsin?.[c.isin] ?? c.isin;
        const pctText = c.totals.unutilizedPct != null ? ` (${c.totals.unutilizedPct}%)` : "";
        return `${sym} ${c.fiscalPeriod}: ${inr(c.totals.unutilizedCr * 1e7)} unutilised${pctText} of ${inr(c.totals.originalCr * 1e7)} raised; ${c.allReconciled ? "annex rows reconcile within tolerance" : "annex rows do not fully reconcile"}`;
      })
      .join("; ");
    parts.push(`Reg-32 proceeds utilisation: ${chText}.`);
  } else if (ipo.emptyStates?.utilization) {
    parts.push(ipo.emptyStates.utilization);
  }
  return done(plan.rawQuestion, "ipo", `${parts.join(" ")}`, {
    factsUsed: ["lockinOverhang", "reg32Utilization"],
    explanation: "Lock-in dates, shares and proceeds rows come from stored exchange/SEBI filings; overhang uses stored price and 20-day ADV, with missing values left null.",
  });
}

function explainAnswer(plan: QueryPlan): PortfolioAnswer {
  const prev = plan.previous;
  if (!prev) {
    return insufficient(plan.rawQuestion, "explain", "There is no previous answer to explain.");
  }
  const facts = prev.factsUsed?.length ? prev.factsUsed.join(", ") : "uploaded portfolio arithmetic and cached verified data";
  const who = prev.entities?.length ? ` for ${prev.entities.join(", ")}` : "";
  return done(
    plan.rawQuestion,
    "explain",
    `The previous answer was computed deterministically from ${facts}${who}, using your uploaded holdings and cached verified data only — no language model inferred it.` +
      (prev.answer ? ` Previous result: “${snippet(prev.answer, 260)}”` : ""),
    { factsUsed: prev.factsUsed ?? [], explanation: "Deterministic answers carry a factsUsed provenance list; this follow-up reports that provenance without re-estimating anything." },
  );
}

export function executeAdvanced(plan: QueryPlan, facts: PortfolioFacts): PortfolioAnswer | null | undefined {
  switch (plan.intent) {
    case "filing":
      return filingAnswer(plan, facts);
    case "tax":
      return taxAnswer(plan, facts);
    case "risks":
      return riskAnswer(plan.rawQuestion, facts);
    case "scenario":
      return scenarioAnswer(plan, facts);
    case "macro":
      return macroAnswer(plan, facts);
    case "surveillance":
      return surveillanceAnswer(plan.rawQuestion, facts);
    case "promises":
      return promisesAnswer(plan, facts);
    case "ipo":
      return ipoAnswer(plan, facts);
    case "explain":
      return explainAnswer(plan);
    default:
      return undefined;
  }
}
