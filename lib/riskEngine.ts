import type {
  HoldingComputed,
  ParsedHolding,
  RiskReport,
  SectorSlice,
  StressResult,
} from "./types";

/**
 * Deterministic portfolio risk engine.
 *
 * Every rupee figure the product shows is computed here. There is no model
 * call, no randomness, no date dependency. Inputs are Zod-validated holdings;
 * outputs are reproducible to the paisa for the same input file.
 */

const EPSILON = 1e-9;

/** Round half-up to paisa, avoiding float drift like 1.005 -> 1.00. */
export function inr(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Math.sign(n) * EPSILON) * 100) / 100;
}

export function pct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Math.sign(n) * EPSILON) * 10000) / 10000;
}

export function computeHoldings(holdings: ParsedHolding[]): HoldingComputed[] {
  const rows = holdings.map((h) => ({
    ...h,
    weightPct: 0,
    sectorKey: h.sector || "UNCLASSIFIED",
  }));

  const total = rows.reduce((s, r) => s + r.currentValue, 0);
  for (const r of rows) r.weightPct = total > 0 ? pct((r.currentValue / total) * 100) : 0;
  return rows.sort((a, b) => b.currentValue - a.currentValue);
}

function bandForHhi(hhi: number): RiskReport["concentration"]["band"] {
  // Standard antitrust reading of HHI, expressed on a 0..1 scale.
  if (hhi < 0.15) return "diversified";
  if (hhi < 0.25) return "moderate";
  if (hhi < 0.4) return "concentrated";
  return "highly concentrated";
}

export function stressSectorDrop(
  sectors: SectorSlice[],
  equityValue: number,
  portfolioValue: number,
  drop = 0.15,
): StressResult {
  const perSector = sectors.map((s) => {
    const lossInr = inr(s.currentValue * drop);
    return {
      sector: s.sector,
      lossInr,
      lossPctOfPortfolio: portfolioValue > 0 ? pct((lossInr / portfolioValue) * 100) : 0,
      weightOfEquityPct: s.weightOfEquityPct,
      weightOfPortfolioPct: s.weightOfPortfolioPct,
    };
  });

  // The sentence shows the whole chain: sector share of equity -> sector share
  // of total value -> 15% of that -> rupee loss. That makes
  // "20.6% x 15% = 3.1% of equity but 2.9% of total" self-evidently consistent.
  const topSectors = perSector.slice(0, 2).map((s) => ({
    ...s,
    sentence:
      `If ${s.sector} falls 15%, your total portfolio value would drop by ` +
      `₹${s.lossInr.toLocaleString("en-IN")} (${s.lossPctOfPortfolio.toFixed(2)}%). ` +
      `${s.sector} is ${s.weightOfEquityPct.toFixed(2)}% of your equity holdings, which is ` +
      `${s.weightOfPortfolioPct.toFixed(2)}% of total portfolio value once ETFs are included; ` +
      `${s.weightOfPortfolioPct.toFixed(2)}% × 15% = ${s.lossPctOfPortfolio.toFixed(2)}%.`,
  }));

  const worst = topSectors[0] ?? {
    sector: "—",
    lossInr: 0,
    lossPctOfPortfolio: 0,
    weightOfEquityPct: 0,
    weightOfPortfolioPct: 0,
    sentence: "There are no equity sectors to stress-test.",
  };
  const allSectorsLossInr = inr(equityValue * drop);

  return {
    worstSector: worst.sector,
    lossInr: worst.lossInr,
    lossPctOfPortfolio: worst.lossPctOfPortfolio,
    topSectors,
    allSectorsLossInr,
    allSectorsLossPct: portfolioValue > 0 ? pct((allSectorsLossInr / portfolioValue) * 100) : 0,
    perSector: perSector.sort((a, b) => b.lossInr - a.lossInr),
  };
}

export interface FundamentalsLite {
  pe?: number | null;
  promoter?: {
    latestPct: number;
    changeBps: number | null;
    pledgePct: number | null;
  } | null;
}

export function computeRisk(
  holdings: ParsedHolding[],
  opts?: { unindexedSymbols?: string[]; fundamentals?: Record<string, FundamentalsLite> },
): RiskReport {
  const computed = computeHoldings(holdings);
  const equity = computed.filter((h) => !h.isEtf);
  const etf = computed.filter((h) => h.isEtf);

  const invested = inr(computed.reduce((s, h) => s + h.investedValue, 0));
  const currentValue = inr(computed.reduce((s, h) => s + h.currentValue, 0));
  const equityValue = inr(equity.reduce((s, h) => s + h.currentValue, 0));
  const etfValue = inr(etf.reduce((s, h) => s + h.currentValue, 0));
  const pnl = inr(currentValue - invested);

  const bySector = new Map<string, SectorSlice>();
  for (const h of equity) {
    const key = h.sectorKey;
    const cur = bySector.get(key) ?? {
      sector: key,
      currentValue: 0,
      invested: 0,
      weightPct: 0,
      weightOfEquityPct: 0,
      weightOfPortfolioPct: 0,
      holdingsCount: 0,
    };
    cur.currentValue = inr(cur.currentValue + h.currentValue);
    cur.invested = inr(cur.invested + h.investedValue);
    cur.holdingsCount += 1;
    bySector.set(key, cur);
  }

  const sectors = [...bySector.values()]
    .map((s) => {
      const equityShare = equityValue > 0 ? pct((s.currentValue / equityValue) * 100) : 0;
      const portfolioShare = currentValue > 0 ? pct((s.currentValue / currentValue) * 100) : 0;
      return {
        ...s,
        weightPct: equityShare,
        weightOfEquityPct: equityShare,
        weightOfPortfolioPct: portfolioShare,
      };
    })
    .sort((a, b) => b.currentValue - a.currentValue);

  const hhi = sectors.reduce((s, x) => s + Math.pow(x.currentValue / (equityValue || 1), 2), 0);
  const top3WeightPct = pct(sectors.slice(0, 3).reduce((s, x) => s + x.weightPct, 0));
  const topSector = sectors[0];

  // Holding-level HHI: Σw² over every position in the file (ETFs included), so
  // a single 21% position is counted as risk even when it sits in a broad
  // sector. Verdict bands and the 0..100 score are fixed, not model-chosen.
  const stockHhi = computed.reduce((s, h) => s + Math.pow(h.weightPct / 100, 2), 0);
  const diversification: RiskReport["diversification"] = {
    hhi: pct(stockHhi),
    effectiveN: stockHhi > 0 ? Math.round((1 / stockHhi) * 100) / 100 : 0,
    score: Math.round(Math.max(0, Math.min(1, 1 - stockHhi)) * 100),
    verdict: stockHhi < 0.15 ? "Diversified" : stockHhi <= 0.25 ? "Balanced" : "Concentrated",
    top5WeightPct: pct(computed.slice(0, 5).reduce((s, h) => s + h.weightPct, 0)),
    holdingsCount: computed.length,
  };

  // Individual-stock concentration, excluding ETFs, as a share of total value.
  const top2Equity = [...equity].sort((a, b) => b.currentValue - a.currentValue).slice(0, 2);
  const top2Stocks = top2Equity.map((h) => ({
    symbol: h.symbol,
    weightPct: currentValue > 0 ? pct((h.currentValue / currentValue) * 100) : 0,
  }));
  const top2StockConcentrationPct = pct(top2Stocks.reduce((s, x) => s + x.weightPct, 0));

  const flags: RiskReport["flags"] = [];
  const biggest = computed[0];
  if (biggest && biggest.weightPct > 20) {
    flags.push({
      code: "SINGLE_STOCK_OVER_20",
      severity: biggest.weightPct > 30 ? "high" : "watch",
      message: `${biggest.symbol} is ${biggest.weightPct.toFixed(2)}% of portfolio value.`,
      valuePct: biggest.weightPct,
    });
  }
  if (topSector && topSector.weightPct > 40) {
    flags.push({
      code: "SECTOR_OVER_40",
      severity: topSector.weightPct > 55 ? "high" : "watch",
      message: `${topSector.sector} is ${topSector.weightPct.toFixed(2)}% of equity holdings.`,
      valuePct: topSector.weightPct,
    });
  }
  if (top3WeightPct > 60) {
    flags.push({
      code: "TOP3_OVER_60",
      severity: "watch",
      message: `Top 3 sectors are ${top3WeightPct.toFixed(2)}% of equity holdings.`,
      valuePct: top3WeightPct,
    });
  }
  const etfWeightPct = currentValue > 0 ? pct((etfValue / currentValue) * 100) : 0;
  if (etfWeightPct > 25) {
    flags.push({
      code: "ETF_HEAVY",
      severity: "info",
      message: `ETFs are ${etfWeightPct.toFixed(2)}% of portfolio value and are excluded from sector math.`,
      valuePct: etfWeightPct,
    });
  }
  const losers = computed.filter((h) => h.pnlPct <= -25);
  if (losers.length > 0) {
    flags.push({
      code: "LOSS_OVER_25",
      severity: "info",
      message: `${losers.length} holding${losers.length > 1 ? "s" : ""} down 25% or more: ${losers
        .map((l) => l.symbol)
        .join(", ")}.`,
    });
  }
  if (opts?.unindexedSymbols?.length) {
    flags.push({
      code: "UNINDEXED_HOLDINGS",
      severity: "info",
      message: `${opts.unindexedSymbols.length} holding${
        opts.unindexedSymbols.length > 1 ? "s have" : " has"
      } no earnings-call document in the index yet, so no brief is generated for ${opts.unindexedSymbols.join(", ")}.`,
    });
  }

  const equitySharePct = currentValue > 0 ? pct((equityValue / currentValue) * 100) : 0;

  // ---- promoter radar -----------------------------------------------------
  const promoterRadar: RiskReport["promoterRadar"] = [];
  for (const h of equity) {
    const f = opts?.fundamentals?.[h.symbol.toUpperCase()];
    const p = f?.promoter;
    if (!p) continue;
    const selling = p.changeBps !== null && p.changeBps <= -25;
    const pledgeHigh = p.pledgePct !== null && p.pledgePct >= 5;
    const pledgeWatch = p.pledgePct !== null && p.pledgePct > 0 && p.pledgePct < 5;
    const severity: RiskReport["promoterRadar"][number]["severity"] = pledgeHigh
      ? "high"
      : selling || pledgeWatch
        ? "watch"
        : "info";
    const parts = [`Promoters hold ${p.latestPct.toFixed(2)}%`];
    if (p.changeBps !== null && p.changeBps !== 0) {
      parts.push(
        `${p.changeBps > 0 ? "up" : "down"} ${Math.abs(p.changeBps)} bps over four quarters`,
      );
    } else if (p.changeBps === 0) {
      parts.push("flat over four quarters");
    }
    parts.push(
      p.pledgePct === null
        ? "no pledge row reported"
        : p.pledgePct > 0
          ? `${p.pledgePct.toFixed(2)}% pledged`
          : "zero pledged",
    );
    promoterRadar.push({
      symbol: h.symbol,
      latestPct: p.latestPct,
      changeBps: p.changeBps,
      pledgePct: p.pledgePct,
      severity,
      message: `${h.symbol}: ${parts.join(" · ")}.`,
    });

    if (selling) {
      flags.push({
        code: "PROMOTER_SELLING",
        severity: p.changeBps !== null && p.changeBps <= -75 ? "high" : "watch",
        message: `${h.symbol} promoters reduced their stake by ${Math.abs(p.changeBps ?? 0)} bps over the latest four quarters.`,
        valuePct: p.changeBps ?? undefined,
      });
    }
    if (pledgeHigh) {
      flags.push({
        code: "PROMOTER_PLEDGE",
        severity: "high",
        message: `${h.symbol} has ${p.pledgePct?.toFixed(2)}% of promoter holding pledged.`,
        valuePct: p.pledgePct ?? undefined,
      });
    } else if (pledgeWatch) {
      flags.push({
        code: "PROMOTER_PLEDGE",
        severity: "watch",
        message: `${h.symbol} has ${p.pledgePct?.toFixed(2)}% of promoter holding pledged.`,
        valuePct: p.pledgePct ?? undefined,
      });
    }
  }

  // ---- weighted portfolio P/E vs Nifty ------------------------------------
  const NIFTY_PE = 22;
  const peRows = equity
    .map((h) => {
      const pe = opts?.fundamentals?.[h.symbol.toUpperCase()]?.pe ?? null;
      return {
        symbol: h.symbol,
        pe: pe !== null && Number.isFinite(pe) && pe > 0 && pe < 200 ? pe : null,
        weightPct: h.weightPct,
      };
    })
    .filter((r) => r.pe !== null);
  const coveredWeightPct = pct(peRows.reduce((s, r) => s + r.weightPct, 0));
  const weightSum = peRows.reduce((s, r) => s + r.weightPct, 0);
  const weightedPe =
    weightSum >= 20
      ? Math.round((peRows.reduce((s, r) => s + (r.pe as number) * r.weightPct, 0) / weightSum) * 10) / 10
      : null;
  const premiumPct = weightedPe !== null ? pct(((weightedPe - NIFTY_PE) / NIFTY_PE) * 100) : null;

  // ---- wealth drivers vs noise --------------------------------------------
  const absPnlTotal = computed.reduce((s, h) => s + Math.abs(h.pnl), 0);
  const wealthDrivers: RiskReport["wealthDrivers"] = {
    top: [...computed]
      .sort((a, b) => Math.abs(b.pnl) - Math.abs(a.pnl))
      .slice(0, 3)
      .map((h) => ({
        symbol: h.symbol,
        pnl: h.pnl,
        pnlPct: h.pnlPct,
        contributionPct: absPnlTotal > 0 ? pct((Math.abs(h.pnl) / absPnlTotal) * 100) : 0,
        weightPct: h.weightPct,
      })),
    noise: computed
      .filter((h) => h.weightPct < 2)
      .map((h) => ({ symbol: h.symbol, weightPct: h.weightPct, currentValue: h.currentValue })),
    note:
      absPnlTotal > 0
        ? "Contribution is each holding's absolute P&L as a share of all absolute P&L, so a large loss counts as much as a large gain. Holdings under 2% of portfolio value cannot move the total meaningfully."
        : "There is no P&L to attribute yet.",
  };

  // ---- three-bucket triage ------------------------------------------------
  const needs = flags
    .filter((f) => f.severity === "high")
    .map((f) => f.message)
    .concat(losers.map((l) => `${l.symbol} is down ${Math.abs(l.pnlPct).toFixed(1)}% and needs a review.`));
  const watch = flags
    .filter((f) => f.severity === "watch")
    .map((f) => f.message)
    .concat(
      weightedPe !== null && premiumPct !== null && premiumPct > 50
        ? [`Weighted portfolio P/E is ${weightedPe.toFixed(1)}x, ${premiumPct.toFixed(0)}% above the stated ${NIFTY_PE}x Nifty reference.`]
        : [],
    );
  const steadySymbols = computed
    .filter((h) => !needs.some((n) => n.includes(h.symbol)) && !watch.some((w) => w.includes(h.symbol)))
    .map((h) => h.symbol);
  const triage: RiskReport["triage"] = [
    {
      bucket: "Needs Attention",
      count: new Set(needs).size,
      message:
        needs.length > 0
          ? "High-severity concentration, drawdown or promoter signals that deserve a look."
          : "No high-severity signal in the deterministic checks.",
      items: [...new Set(needs)],
    },
    {
      bucket: "Watch Closely",
      count: new Set(watch).size,
      message:
        watch.length > 0
          ? "Thresholds crossed, but not at a level that demands immediate action."
          : "No watch-level threshold was crossed.",
      items: [...new Set(watch)],
    },
    {
      bucket: "Looking Steady",
      count: steadySymbols.length,
      message:
        steadySymbols.length > 0
          ? "No deterministic concentration, drawdown or promoter flag on these holdings."
          : "Every holding has at least one flag.",
      items: steadySymbols,
    },
  ];

  const portfolioPe: RiskReport["portfolioPe"] = {
    pe: weightedPe,
    niftyPe: NIFTY_PE,
    premiumPct,
    coveredWeightPct,
    holdings: peRows,
    note:
      weightedPe === null
        ? `P/E coverage is only ${coveredWeightPct.toFixed(1)}% of equity, so a weighted P/E would be misleading and is not shown.`
        : `Weighted by equity value across ${peRows.length} holdings covering ${coveredWeightPct.toFixed(1)}% of equity. Compared with a stated Nifty reference of ${NIFTY_PE}x; this is arithmetic, not a valuation call.`,
  };


  return {
    totals: {
      invested,
      currentValue,
      pnl,
      pnlPct: invested > 0 ? pct((pnl / invested) * 100) : 0,
      equityValue,
      etfValue,
      etfWeightPct,
      holdingsCount: computed.length,
      etfCount: etf.length,
    },
    triage,
    wealthDrivers,
    portfolioPe,
    promoterRadar,
    sectors,
    concentration: {
      hhi: pct(hhi),
      band: bandForHhi(hhi),
      topSector: topSector?.sector ?? "—",
      topSectorWeightPct: topSector?.weightPct ?? 0,
      topSectorWeightOfPortfolioPct: topSector?.weightOfPortfolioPct ?? 0,
      top3WeightPct,
      top2StockConcentrationPct,
      top2Stocks,
    },
    diversification,
    flags,
    stress15Pct: stressSectorDrop(sectors, equityValue, currentValue, 0.15),
    denominators: {
      totalValue: currentValue,
      equityValue,
      etfValue,
      equitySharePct,
      etfSharePct: pct(100 - equitySharePct),
      note:
        "Sector percentages are shares of equity holdings only. Rupee stress losses are shares of total portfolio value, " +
        "which includes ETFs. Equity is " +
        equitySharePct.toFixed(2) +
        "% of total value, so an equity-only sector weight is always larger than the same sector's weight of the whole portfolio.",
    },
    reconciliation: {
      brokerInvested: undefined,
      brokerCurrentValue: undefined,
      deltaInvested: null,
      deltaCurrentValue: null,
      ok: null,
    },
  };
}

/** Fills reconciliation from the broker summary block without doing any math in the UI. */
export function reconcile(
  report: RiskReport,
  summary: { invested?: number; currentValue?: number } | undefined,
): RiskReport {
  const deltaInvested = summary?.invested !== undefined ? inr(report.totals.invested - summary.invested) : null;
  const deltaCurrentValue =
    summary?.currentValue !== undefined ? inr(report.totals.currentValue - summary.currentValue) : null;
  const ok =
    deltaInvested === null && deltaCurrentValue === null
      ? null
      : Math.abs(deltaInvested ?? 0) <= 1 && Math.abs(deltaCurrentValue ?? 0) <= 1;
  return {
    ...report,
    reconciliation: {
      brokerInvested: summary?.invested,
      brokerCurrentValue: summary?.currentValue,
      deltaInvested,
      deltaCurrentValue,
      ok,
    },
  };
}
