import type { PortfolioHolding } from "./types";

/** Round half-up to the paisa, matching the risk engine. */
export function roundPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Math.sign(n) * 1e-9) * 10000) / 10000;
}

export function pct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export function inr(n: number): string {
  const value = Number.isFinite(n) ? n : 0;
  return `${value < 0 ? "−" : ""}₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.abs(Math.round(value)))}`;
}

export function signedMoney(n: number): string {
  return n < 0 ? `loss of ${inr(Math.abs(n))}` : `gain of ${inr(n)}`;
}

/** Cost basis for a holding, using broker-reported invested value first. */
export function holdingCost(h: PortfolioHolding): number | null {
  if (typeof h.investedValue === "number" && Number.isFinite(h.investedValue)) return h.investedValue;
  if (typeof h.pnl === "number" && Number.isFinite(h.pnl)) return h.currentValue - h.pnl;
  if (
    typeof h.qty === "number" &&
    typeof h.avgPrice === "number" &&
    Number.isFinite(h.qty) &&
    Number.isFinite(h.avgPrice)
  ) {
    return h.qty * h.avgPrice;
  }
  return null;
}

export function holdingPnl(h: PortfolioHolding): number | null {
  if (typeof h.pnl === "number" && Number.isFinite(h.pnl)) return h.pnl;
  const cost = holdingCost(h);
  return cost === null ? null : h.currentValue - cost;
}

export function holdingPnlPct(h: PortfolioHolding): number | null {
  const pnl = holdingPnl(h);
  const cost = holdingCost(h);
  return pnl === null || cost === null || cost <= 0 ? null : (pnl / cost) * 100;
}

export function holdingLtp(h: PortfolioHolding): number | null {
  if (typeof h.ltp === "number" && Number.isFinite(h.ltp) && h.ltp > 0) return h.ltp;
  if (typeof h.qty === "number" && h.qty > 0) return h.currentValue / h.qty;
  return null;
}

export function holdingAvgPrice(h: PortfolioHolding): number | null {
  if (typeof h.avgPrice === "number" && Number.isFinite(h.avgPrice) && h.avgPrice > 0) return h.avgPrice;
  const cost = holdingCost(h);
  if (cost !== null && typeof h.qty === "number" && h.qty > 0) return cost / h.qty;
  return null;
}

export function formatQty(n: number): string {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n);
}
