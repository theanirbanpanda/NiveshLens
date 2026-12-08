import type {
  HoldingComputed,
  HoldingInput,
  Portfolio,
  RiskReport,
  SectorSlice,
  StressResult,
} from "./types";

/**
 * Deterministic portfolio risk engine.
 *
 * Every rupee figure the product shows is computed here. There is no model
 * call, no randomness, no date dependency. Inputs are the parsed holdings;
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

const ETF_ISIN_PREFIXES = ["INF"]; // Indian mutual-fund / ETF ISINs
const ETF_SYMBOL_HINTS = ["ETF", "BEES", "GOLD", "SILVER", "LIQUID", "NIFTY"];

export function isEtf(h: HoldingInput): boolean {
  const type = (h.instrumentType ?? "").toUpperCase();
  if (type.includes("ETF")) return true;
  if (h.sector.toUpperCase() === "ETF") return true;
  if (ETF_ISIN_PREFIXES.some((p) => h.isin.toUpperCase().startsWith(p))) return true;
  return ETF_SYMBOL_HINTS.some((k) => h.symbol.toUpperCase().includes(k));
}

export function computeHoldings(portfolio: Portfolio): HoldingComputed[] {
  const rows = portfolio.holdings.map((h) => {
    const invested = inr(h.quantity * h.averagePrice);
    const currentValue = inr(h.quantity * h.lastPrice);
    const pnl = inr(currentValue - invested);
    const pnlPct = invested > 0 ? pct((pnl / invested) * 100) : 0;
    return {
      ...h,
      invested,
      currentValue,
      pnl,
      pnlPct,
      weightPct: 0,
      isEtf: isEtf(h),
      sectorKey: h.sector || "UNCLASSIFIED",
    } satisfies HoldingComputed;
  });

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

export function stressSectorDrop(sectors: SectorSlice[], equityValue: number, drop = 0.15): StressResult {
  const perSector = sectors.map((s) => {
    const lossInr = inr(s.currentValue * drop);
    return {
      sector: s.sector,
      lossInr,
      lossPctOfPortfolio: equityValue > 0 ? pct((lossInr / equityValue) * 100) : 0,
    };
  });
  const worst = [...perSector].sort((a, b) => b.lossInr - a.lossInr)[0] ?? {
    sector: "—",
    lossInr: 0,
    lossPctOfPortfolio: 0,
  };
  const allSectorsLossInr = inr(equityValue * drop);
  return {
    worstSector: worst.sector,
    lossInr: worst.lossInr,
    lossPctOfPortfolio: worst.lossPctOfPortfolio,
    allSectorsLossInr,
    allSectorsLossPct: equityValue > 0 ? pct((allSectorsLossInr / equityValue) * 100) : 0,
    perSector: perSector.sort((a, b) => b.lossInr - a.lossInr),
  };
}

export function computeRisk(portfolio: Portfolio, opts?: { unindexedSymbols?: string[] }): RiskReport {
  const holdings = computeHoldings(portfolio);
  const equity = holdings.filter((h) => !h.isEtf);
  const etf = holdings.filter((h) => h.isEtf);

  const invested = inr(holdings.reduce((s, h) => s + h.invested, 0));
  const currentValue = inr(holdings.reduce((s, h) => s + h.currentValue, 0));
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
      holdingsCount: 0,
    };
    cur.currentValue = inr(cur.currentValue + h.currentValue);
    cur.invested = inr(cur.invested + h.invested);
    cur.holdingsCount += 1;
    bySector.set(key, cur);
  }

  const sectors = [...bySector.values()]
    .map((s) => ({
      ...s,
      weightPct: equityValue > 0 ? pct((s.currentValue / equityValue) * 100) : 0,
    }))
    .sort((a, b) => b.currentValue - a.currentValue);

  const hhi = sectors.reduce((s, x) => s + Math.pow(x.currentValue / (equityValue || 1), 2), 0);
  const top3WeightPct = pct(sectors.slice(0, 3).reduce((s, x) => s + x.weightPct, 0));
  const topSector = sectors[0];

  const flags: RiskReport["flags"] = [];
  const biggest = holdings[0];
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
  const losers = holdings.filter((h) => h.pnlPct <= -25);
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

  const summary = portfolio.meta.brokerSummary;
  const deltaInvested = summary?.invested !== undefined ? inr(invested - summary.invested) : null;
  const deltaCurrentValue = summary?.currentValue !== undefined ? inr(currentValue - summary.currentValue) : null;
  const ok =
    deltaInvested === null && deltaCurrentValue === null
      ? null
      : Math.abs(deltaInvested ?? 0) <= 1 && Math.abs(deltaCurrentValue ?? 0) <= 1;

  return {
    totals: {
      invested,
      currentValue,
      pnl,
      pnlPct: invested > 0 ? pct((pnl / invested) * 100) : 0,
      equityValue,
      etfValue,
      etfWeightPct,
      holdingsCount: holdings.length,
      etfCount: etf.length,
    },
    sectors,
    concentration: {
      hhi: pct(hhi),
      band: bandForHhi(hhi),
      topSector: topSector?.sector ?? "—",
      topSectorWeightPct: topSector?.weightPct ?? 0,
      top3WeightPct,
    },
    flags,
    stress15Pct: stressSectorDrop(sectors, equityValue, 0.15),
    reconciliation: {
      brokerInvested: summary?.invested,
      brokerCurrentValue: summary?.currentValue,
      deltaInvested,
      deltaCurrentValue,
      ok,
    },
  };
}
