import type { IntelSummary } from "../stockIntel";
import type { AskExtras, Evidence, HoldingFacts, PortfolioFacts, PortfolioHolding, SectorFacts, ThemeFacts } from "./types";
import { holdingCost, holdingPnl, holdingPnlPct, pct, roundPct } from "./format";

function concentrationBand(hhi: number): PortfolioFacts["concentrationBand"] {
  if (hhi < 0.15) return "diversified";
  if (hhi < 0.25) return "moderate";
  if (hhi < 0.4) return "concentrated";
  return "highly concentrated";
}

export function buildFacts(args: {
  holdings: PortfolioHolding[];
  intel: Map<string, IntelSummary>;
  evidence: Evidence[];
  themes: ThemeFacts[];
  extras?: AskExtras;
}): PortfolioFacts {
  const { holdings, intel, evidence, themes } = args;
  const extras = args.extras ?? {};
  const total = holdings.reduce((s, h) => s + (Number.isFinite(h.currentValue) ? h.currentValue : 0), 0);
  const equityRows = holdings.filter((h) => !h.isEtf);
  const equity = equityRows.reduce((s, h) => s + (Number.isFinite(h.currentValue) ? h.currentValue : 0), 0);
  const etfValue = total - equity;
  const sortedHoldings = [...holdings].sort((a, b) => b.currentValue - a.currentValue);

  const evidenceByTicker = new Map<string, Evidence[]>();
  for (const e of evidence) {
    const key = e.ticker.toUpperCase();
    const list = evidenceByTicker.get(key) ?? [];
    list.push(e);
    evidenceByTicker.set(key, list);
  }

  const rows: HoldingFacts[] = sortedHoldings.map((h, i) => {
    const upper = h.symbol.toUpperCase();
    const intelRow = intel.get(upper);
    const weight = total > 0 ? pct((h.currentValue / total) * 100) : 0;
    return {
      holding: h,
      symbol: h.symbol,
      upper,
      sector: h.sector || "Unclassified",
      isEtf: Boolean(h.isEtf),
      value: h.currentValue,
      weight,
      cost: holdingCost(h),
      pnl: holdingPnl(h),
      pnlPct: holdingPnlPct(h),
      rank: i + 1,
      intel: intelRow,
      evidence: evidenceByTicker.get(upper) ?? [],
    };
  });
  const bySymbol = new Map(rows.map((r) => [r.upper, r]));

  const withCost = rows.filter((r) => r.cost !== null && r.pnl !== null);
  const invested = withCost.reduce((s, r) => s + (r.cost as number), 0);
  const pnl = withCost.reduce((s, r) => s + (r.pnl as number), 0);
  const pnlPct = invested > 0 ? (pnl / invested) * 100 : 0;

  const sectorMap = new Map<string, HoldingFacts[]>();
  for (const r of rows.filter((x) => !x.isEtf)) {
    const key = r.sector || "Unclassified";
    const list = sectorMap.get(key) ?? [];
    list.push(r);
    sectorMap.set(key, list);
  }
  const sectors: SectorFacts[] = [...sectorMap.entries()]
    .map(([sector, memberRows]) => {
      const value = memberRows.reduce((s, r) => s + r.value, 0);
      const knownCost = memberRows.filter((r) => r.cost !== null && r.pnl !== null);
      const cost = knownCost.length > 0 ? knownCost.reduce((s, r) => s + (r.cost as number), 0) : null;
      const sectorPnl = knownCost.length > 0 ? knownCost.reduce((s, r) => s + (r.pnl as number), 0) : null;
      return {
        sector,
        value,
        equityPct: equity > 0 ? pct((value / equity) * 100) : 0,
        portfolioPct: total > 0 ? pct((value / total) * 100) : 0,
        cost,
        pnl: sectorPnl,
        pnlPct: cost !== null && cost > 0 && sectorPnl !== null ? (sectorPnl / cost) * 100 : null,
        holdings: memberRows,
      };
    })
    .sort((a, b) => b.value - a.value);
  const sectorByKey = new Map(sectors.map((s) => [s.sector.toUpperCase(), s]));

  const weights = rows.map((r) => (total > 0 ? r.value / total : 0));
  const hhi = weights.reduce((s, w) => s + w * w, 0);
  const topPct = (n: number) => total > 0 ? pct((rows.slice(0, n).reduce((s, r) => s + r.value, 0) / total) * 100) : 0;

  const withPnl = rows.filter((r): r is HoldingFacts & { pnl: number } => r.pnl !== null);
  const byAbs = [...withPnl].sort((a, b) => b.pnl - a.pnl || b.value - a.value);
  const byRoi = rows
    .filter((r): r is HoldingFacts & { pnlPct: number } => r.pnlPct !== null)
    .sort((a, b) => b.pnlPct - a.pnlPct || b.value - a.value);

  let peSum = 0;
  let peWeight = 0;
  let covered = 0;
  for (const r of rows.filter((x) => !x.isEtf)) {
    const pe = r.intel?.fundamentals?.pe;
    if (pe && pe > 0 && pe < 200) {
      peSum += pe * r.value;
      peWeight += r.value;
      covered += r.value;
    }
  }
  const weightedPe =
    peWeight > 0
      ? { pe: Math.round((peSum / peWeight) * 10) / 10, coveragePct: equity > 0 ? pct((covered / equity) * 100) : 0, coveredValue: covered }
      : null;

  const indexedCount = rows.filter((r) => !r.isEtf && r.intel).length;
  const fundamentalsCount = rows.filter((r) => !r.isEtf && r.intel?.fundamentals).length;

  const rawHistory = extras.history;
  const safeHistory = Array.isArray(rawHistory)
    ? rawHistory.filter((h) => Boolean(h) && typeof h === "object" && typeof h.question === "string")
    : [];
  const safeExtras: AskExtras = {
    ...extras,
    surveillance: Array.isArray(extras.surveillance) ? extras.surveillance : undefined,
    history: safeHistory,
  };

  return {
    holdings,
    rows,
    bySymbol,
    total,
    equity,
    etfValue,
    invested,
    pnl,
    pnlPct,
    costCovered: withCost.length,
    equityCount: equityRows.length,
    etfCount: holdings.length - equityRows.length,
    sectors,
    sectorByKey,
    hhi: roundPct(hhi),
    effectiveN: hhi > 0 ? Math.round((1 / hhi) * 100) / 100 : 0,
    top1Pct: topPct(1),
    top2Pct: topPct(2),
    top3Pct: topPct(3),
    top5Pct: topPct(5),
    concentrationBand: concentrationBand(hhi),
    withPnl,
    byAbs,
    byRoi,
    etfs: rows.filter((r) => r.isEtf),
    intel,
    evidence,
    themes,
    extras: safeExtras,
    weightedPe,
    indexedCount,
    fundamentalsCount,
    promises: extras.ledger ?? null,
    ipo: extras.ipo ?? null,
    contagion: extras.contagion ?? null,
    history: safeExtras.history ?? [],
  };
}
