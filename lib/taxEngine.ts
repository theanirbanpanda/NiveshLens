/**
 * FY 2026–27 capital-gains arithmetic.
 *
 * Pure code. The model never touches this file. Numbers are computed from the
 * uploaded holdings rows (quantity, quantity long term, unrealised P&L, ISIN)
 * and Indian tax rates for the year; the output is a deterministic estimate,
 * not advice, with the STT and same-scrip-repurchase caveats printed on screen.
 */

export const STCG_BASE_RATE_PCT = 20;
export const LTCG_BASE_RATE_PCT = 12.5;
export const CESS_PCT = 4;
/** Effective listed-equity rates including the 4% health & education cess. */
export const STCG_RATE_PCT = 20.8; // 20% + 4% cess
export const LTCG_RATE_PCT = 13; // 12.5% + 4% cess
export const LTCG_EXEMPTION_INR = 125_000;
export const DELIVERY_STT_PCT = 0.1;
/** A short-term winner above this is surfaced as a conversion watch item. */
export const ST_WINNER_WATCH_INR = 10_000;

export interface TaxHoldingInput {
  symbol: string;
  isin: string;
  sector: string;
  isEtf: boolean;
  qty: number;
  /** Zerodha "Quantity Long Term"; null when the file does not carry it. */
  qtyLongTerm: number | null;
  investedValue: number;
  currentValue: number;
  pnl: number;
  ltp: number;
}

export type AssetClass = "listed_equity" | "commodity_etf" | "other_etf";

export interface TaxHolding {
  symbol: string;
  isin: string;
  sector: string;
  assetClass: AssetClass;
  qty: number;
  qtyLongTerm: number;
  qtyShortTerm: number;
  tenureKnown: boolean;
  shortTermPnl: number;
  longTermPnl: number;
  currentValue: number;
  /** 0.1% on delivery sales of listed equity; commodity ETFs do not pay STT. */
  sttPct: number;
  stcgEligible: boolean;
  note: string;
}

export interface HarvestRow {
  symbol: string;
  isin: string;
  assetClass: AssetClass;
  lossInr: number;
  currentValue: number;
  sttInr: number;
  taxOffsetInr: number;
  netSavingInr: number;
  reason: string;
}

export interface ShortTermWinner {
  symbol: string;
  unrealisedGainInr: number;
  qtyShortTerm: number;
  currentValue: number;
  message: string;
}

export interface TaxSummary {
  holdings: TaxHolding[];
  grossStcgGainsInr: number;
  shortTermLossesInr: number;
  netStcgTaxableInr: number;
  grossLtcgGainsInr: number;
  longTermLossesInr: number;
  /** Excess short-term loss that offsets long-term gains (Section 70/71). */
  stclAgainstLtcgInr: number;
  netLtcgBeforeExemptionInr: number;
  taxableLtcgInr: number;
  ltcgExemptionInr: number;
  unoffsetStcgTaxInr: number;
  ltcgTaxInr: number;
  totalEstimatedTaxInr: number;
  harvestableStLossInr: number;
  harvestableLtLossInr: number;
  harvestRows: HarvestRow[];
  grossTaxSavingsInr: number;
  sttCostInr: number;
  netTaxSavingsInr: number;
  stcgRatePct: number;
  ltcgRatePct: number;
  sttRatePct: number;
  shortTermWinners: ShortTermWinner[];
  etfFlags: Array<{ symbol: string; assetClass: AssetClass; note: string }>;
  tenureCoveragePct: number;
  disclaimer: string;
}

function round2(n: number): number {
  return Math.round((n + Math.sign(n) * 1e-9) * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/**
 * A commodity ETF is identified by an INF-prefixed ISIN plus a bullion/commodity
 * name. Equity ETFs keep the listed-equity STT treatment.
 */
export function assetClassFor(h: TaxHoldingInput): AssetClass {
  const hay = `${h.symbol} ${h.sector}`.toUpperCase();
  if (h.isEtf && /GOLD|SILVER|COMMODITY|CRUDE|BULLION/.test(hay)) return "commodity_etf";
  if (h.isEtf) return "other_etf";
  if (/^INF/.test(h.isin) && /GOLD|SILVER|COMMODITY/.test(hay)) return "commodity_etf";
  return "listed_equity";
}

export function computeTax(rows: TaxHoldingInput[]): TaxSummary {
  const holdings: TaxHolding[] = rows.map((h) => {
    const qty = Number.isFinite(h.qty) ? Math.max(0, h.qty) : 0;
    const tenureKnown = h.qtyLongTerm !== null && Number.isFinite(h.qtyLongTerm);
    const qtyLong = tenureKnown ? clamp(h.qtyLongTerm as number, 0, qty) : 0;
    const qtyShort = Math.max(0, qty - qtyLong);
    const longShare = qty > 0 ? qtyLong / qty : 0;
    const longTermPnl = round2(h.pnl * longShare);
    const shortTermPnl = round2(h.pnl - longTermPnl);
    const assetClass = assetClassFor(h);
    const sttPct = assetClass === "listed_equity" ? DELIVERY_STT_PCT : 0;
    return {
      symbol: h.symbol,
      isin: h.isin,
      sector: h.sector,
      assetClass,
      qty,
      qtyLongTerm: qtyLong,
      qtyShortTerm: qtyShort,
      tenureKnown,
      shortTermPnl,
      longTermPnl,
      currentValue: h.currentValue,
      sttPct,
      stcgEligible: assetClass !== "commodity_etf",
      note:
        assetClass === "commodity_etf"
          ? "Non-equity commodity ETF: short-term gains are taxed at your slab rate and long-term gains after 24 months at 12.5% + cess. Excluded from this equity estimate — confirm with your CA."
          : assetClass === "other_etf"
            ? `${tenureKnown ? (qtyShort > 0 ? `${qtyShort} of ${qty} units are still short-term.` : "All units are long-term.") : "Lot tenure missing from the file; treated as short-term so the estimate is conservative."} ETF tax follows the scheme's asset class; confirm classification with your CA.`
            : tenureKnown
              ? qtyShort > 0
                ? `${qtyShort} of ${qty} units are still short-term.`
                : "All units are long-term."
              : "Lot tenure missing from the file; treated as short-term so the estimate is conservative.",
    };
  });

  // Only listed equity / equity-oriented ETFs follow Sections 111A/112A. A
  // commodity ETF is non-equity and is not given the 20.8% STCG rate or the
  // ₹1.25L LTCG exemption; its tax depends on the investor's slab.
  const equityHoldings = holdings.filter((h) => h.assetClass !== "commodity_etf");

  const grossStcgGainsInr = round2(
    equityHoldings.reduce((s, h) => s + Math.max(0, h.shortTermPnl), 0),
  );
  const shortTermLossesInr = round2(
    equityHoldings.reduce((s, h) => s + Math.max(0, -h.shortTermPnl), 0),
  );

  const grossLtcgGainsInr = round2(
    equityHoldings.reduce((s, h) => s + Math.max(0, h.longTermPnl), 0),
  );
  const longTermLossesInr = round2(
    equityHoldings.reduce((s, h) => s + Math.max(0, -h.longTermPnl), 0),
  );

  // Section 70 set-off: short-term losses reduce STCG first (higher rate);
  // only the excess then offsets LTCG. Long-term losses offset LTCG only.
  const stclUsedAgainstStcg = Math.min(shortTermLossesInr, grossStcgGainsInr);
  const netStcgTaxableInr = round2(grossStcgGainsInr - stclUsedAgainstStcg);
  const excessStcl = round2(shortTermLossesInr - stclUsedAgainstStcg);
  const ltclUsedAgainstLtcg = Math.min(longTermLossesInr, grossLtcgGainsInr);
  const ltcgAfterLtcl = round2(grossLtcgGainsInr - ltclUsedAgainstLtcg);
  const stclAgainstLtcgInr = round2(Math.min(excessStcl, ltcgAfterLtcl));
  const netLtcgBeforeExemptionInr = round2(ltcgAfterLtcl - stclAgainstLtcgInr);
  const taxableLtcgInr = round2(Math.max(0, netLtcgBeforeExemptionInr - LTCG_EXEMPTION_INR));

  const unoffsetStcgTaxInr = round2((netStcgTaxableInr * STCG_RATE_PCT) / 100);
  const ltcgTaxInr = round2((taxableLtcgInr * LTCG_RATE_PCT) / 100);

  // ── Harvesting: only losses that actually reduce a tax bill survive STT ──
  const lossRows = equityHoldings
    .filter((h) => h.shortTermPnl < 0)
    .map((h) => {
      const lossInr = Math.abs(h.shortTermPnl);
      const sttInr = round2((h.currentValue * h.sttPct) / 100);
      return {
        symbol: h.symbol,
        isin: h.isin,
        assetClass: h.assetClass,
        lossInr,
        currentValue: h.currentValue,
        sttInr,
        taxOffsetInr: 0,
        netSavingInr: 0,
        reason: "Short-term loss; selling incurs 0.1% delivery STT.",
      };
    })
    .sort((a, b) => b.lossInr - a.lossInr);

  let remainingStcgOffset = netStcgTaxableInr;
  let remainingLtcgOffset = taxableLtcgInr;
  const harvestRows: HarvestRow[] = [];
  let grossTaxSavingsInr = 0;
  let sttCostInr = 0;
  for (const row of lossRows) {
    if (remainingStcgOffset <= 0 && remainingLtcgOffset <= 0) break;
    const offsetStcgLoss = Math.min(row.lossInr, remainingStcgOffset);
    const offsetLtcgLoss = Math.min(Math.max(0, row.lossInr - offsetStcgLoss), remainingLtcgOffset);
    const offset = round2(
      (offsetStcgLoss * STCG_RATE_PCT) / 100 + (offsetLtcgLoss * LTCG_RATE_PCT) / 100,
    );
    const net = round2(offset - row.sttInr);
    if (net <= 0) continue;
    harvestRows.push({ ...row, taxOffsetInr: offset, netSavingInr: net });
    grossTaxSavingsInr += offset;
    sttCostInr += row.sttInr;
    remainingStcgOffset = round2(remainingStcgOffset - offsetStcgLoss);
    remainingLtcgOffset = round2(remainingLtcgOffset - offsetLtcgLoss);
  }

  const harvestableStLossInr = round2(lossRows.reduce((s, r) => s + r.lossInr, 0));
  const harvestableLtLossInr = round2(
    equityHoldings.reduce((s, h) => s + Math.max(0, -h.longTermPnl), 0),
  );

  const shortTermWinners: ShortTermWinner[] = equityHoldings
    .filter((h) => h.qtyShortTerm > 0 && h.shortTermPnl >= ST_WINNER_WATCH_INR)
    .sort((a, b) => b.shortTermPnl - a.shortTermPnl)
    .map((h) => ({
      symbol: h.symbol,
      unrealisedGainInr: h.shortTermPnl,
      qtyShortTerm: h.qtyShortTerm,
      currentValue: round2((h.currentValue * h.qtyShortTerm) / Math.max(h.qty, 1)),
      message: `${h.qtyShortTerm} units are still short-term; a sale now is taxed at ${STCG_RATE_PCT}% instead of ${LTCG_RATE_PCT}% after 12 months.`,
    }));

  const etfFlags = holdings
    .filter((h) => h.assetClass !== "listed_equity")
    .map((h) => ({ symbol: h.symbol, assetClass: h.assetClass, note: h.note }));

  const tenureRows = holdings.filter((h) => h.qty > 0);
  const tenureCoveragePct =
    tenureRows.length === 0
      ? 0
      : (tenureRows.filter((h) => h.tenureKnown).length / tenureRows.length) * 100;

  return {
    holdings,
    grossStcgGainsInr,
    shortTermLossesInr,
    netStcgTaxableInr,
    grossLtcgGainsInr,
    longTermLossesInr,
    stclAgainstLtcgInr,
    netLtcgBeforeExemptionInr,
    taxableLtcgInr,
    ltcgExemptionInr: LTCG_EXEMPTION_INR,
    unoffsetStcgTaxInr,
    ltcgTaxInr,
    totalEstimatedTaxInr: round2(unoffsetStcgTaxInr + ltcgTaxInr),
    harvestableStLossInr,
    harvestableLtLossInr,
    harvestRows: harvestRows.slice(0, 8),
    grossTaxSavingsInr: round2(grossTaxSavingsInr),
    sttCostInr: round2(sttCostInr),
    netTaxSavingsInr: round2(grossTaxSavingsInr - sttCostInr),
    stcgRatePct: STCG_RATE_PCT,
    ltcgRatePct: LTCG_RATE_PCT,
    sttRatePct: DELIVERY_STT_PCT,
    shortTermWinners: shortTermWinners.slice(0, 5),
    etfFlags,
    tenureCoveragePct: round2(tenureCoveragePct),
    disclaimer:
      "Estimate only, not tax advice. Rates include 4% health & education cess; surcharge is not modelled because it depends on your total income. Where lot data is missing, P&L is split pro-rata by quantity — actual lot dates and cost basis decide the split. Commodity ETFs follow non-equity rules and are excluded from this equity estimate. Same-scrip repurchase around a loss sale can attract scrutiny; the 0.1% delivery STT is non-deductible and is netted here. Confirm every number with a chartered accountant before acting.",
  };
}
