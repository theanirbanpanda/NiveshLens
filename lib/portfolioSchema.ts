import { z } from "zod";
import type { ParsedPortfolio } from "./types";

/**
 * Canonical portfolio template.
 *
 * Every broker file is an adapter input only: the importer normalises it into
 * this fixed shape, Zod-validates it, and all downstream risk, tax, contagion
 * and Ask logic operates on this canonical document. Nothing here is persisted
 * — the document lives only in the request / browser workspace memory.
 */
export const CANONICAL_PORTFOLIO_VERSION = 1 as const;

export const CanonicalHoldingSchema = z.object({
  symbol: z.string().min(1),
  isin: z.string(),
  sector: z.string().min(1),
  qty: z.number().finite().positive(),
  avgPrice: z.number().finite().nonnegative(),
  ltp: z.number().finite().nonnegative(),
  investedValue: z.number().finite().nonnegative(),
  currentValue: z.number().finite().nonnegative(),
  pnl: z.number().finite(),
  pnlPct: z.number().finite(),
  isEtf: z.boolean(),
  qtyLongTerm: z.number().finite().nonnegative().optional(),
  reportedPnl: z.number().finite().optional(),
});

export const CanonicalHoldingsSchema = z.array(CanonicalHoldingSchema).min(1);

export const CanonicalPortfolioSchema = z.object({
  schemaVersion: z.literal(CANONICAL_PORTFOLIO_VERSION),
  holdings: CanonicalHoldingsSchema,
  meta: z.object({
    broker: z.enum(["zerodha", "groww", "dhan", "indmoney", "upstox", "angelone", "generic"]),
    format: z.enum(["xlsx", "xls", "ods", "csv"]),
    sheetName: z.string().min(1),
    rowCount: z.number().int().nonnegative(),
    mappingSource: z.enum(["zerodha", "broker", "alias", "model", "manual"]),
    autoMapped: z.boolean(),
    warnings: z.array(z.string()),
  }).passthrough(),
});

export function assertCanonicalPortfolio(portfolio: ParsedPortfolio): ParsedPortfolio {
  CanonicalPortfolioSchema.parse(portfolio);
  return portfolio;
}
