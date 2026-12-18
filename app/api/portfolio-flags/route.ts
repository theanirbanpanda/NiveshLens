import { NextResponse } from "next/server";
import { z } from "zod";
import { readIntelSummaries } from "@/lib/stockIntel";
import { isDatabaseUnavailable } from "@/lib/db";
import { loadPromiseLedger } from "@/lib/promiseLedgerStore";
import { loadIpoAccountability } from "@/lib/ipoAccountability";
import { buildPortfolioHealth, type HealthSurveillanceRow } from "@/lib/portfolioHealth";
import type { Category } from "@/lib/categories";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HoldingSchema = z.object({
  symbol: z.string().min(1).max(24),
  isin: z.string().max(20).optional(),
  sector: z.string().max(80).optional(),
  currentValue: z.number().finite().nonnegative(),
  weightPct: z.number().finite().optional(),
  isEtf: z.boolean().optional(),
});

const SurveillanceSchema = z.object({
  symbol: z.string().min(1).max(24),
  isin: z.string().max(20).optional(),
  currentValue: z.number().finite().nonnegative(),
  weightPct: z.number().finite().nonnegative(),
  category: z.string().max(80),
  reason: z.enum(["ASM/GSM", "T2T series", "ASM/GSM + T2T"]),
});

const BodySchema = z.object({
  holdings: z.array(HoldingSchema).min(1).max(200),
  /** Exchange surveillance rows the analysis response already produced. */
  surveillance: z.array(SurveillanceSchema).max(200).optional(),
});

interface ThemeStock {
  ticker: string;
  company: string;
  pageNumber: number;
  quote: string;
  headline: string;
  claim: string;
  sourceUrl: string;
  sourceTitle: string;
  exposureInr: number;
  weightPct: number;
}

interface Theme {
  id: string;
  category: Category;
  label: string;
  shared: boolean;
  exposureInr: number;
  exposurePct: number;
  stockCount: number;
  stocks: ThemeStock[];
}

/**
 * Deterministic cross-portfolio aggregation.
 *
 * Each stock brief already passed verbatim verification. This route only groups
 * the verified red-flag categories and sums the rupees, so "62% of your equity
 * is exposed to margin pressure" is arithmetic, not a model sentence.
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "portfolio-flags",
    perMinute: 60,
    perDayIp: 500,
    globalGroup: "compute",
    globalPerDay: 3000,
  });
  if (limited) return limited;
  let json: unknown;
  try {
    json = await readJsonBody(request);
  } catch (err) {
    if (isBodyTooLarge(err)) {
      return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
    }
    return NextResponse.json({ error: "Send JSON: {\"holdings\":[...]}" }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid holdings payload.", detail: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const holdings = parsed.data.holdings.filter((h) => !h.isEtf);
  const totalValue = parsed.data.holdings.reduce((s, h) => s + h.currentValue, 0);
  const equityValue = holdings.reduce((s, h) => s + h.currentValue, 0);
  const weightOf = (h: { currentValue: number; weightPct?: number }) =>
    totalValue > 0 ? (h.currentValue / totalValue) * 100 : (h.weightPct ?? 0);

  // Promise audit, Reg-32 proceeds and the brief cache are independent reads.
  // Start all three together so the route pays one round-trip, not three.
  const ledgerHoldings = holdings
    .filter((h) => h.isin)
    .map((h) => ({ symbol: h.symbol.toUpperCase(), isin: (h.isin as string).toUpperCase() }));
  const ipoHoldings = parsed.data.holdings
    .filter((h) => h.isin)
    .map((h) => ({
      symbol: h.symbol.toUpperCase(),
      isin: (h.isin as string).toUpperCase(),
      currentValue: h.currentValue,
    }));
  const secondary = Promise.allSettled([
    ledgerHoldings.length > 0 ? loadPromiseLedger(ledgerHoldings) : Promise.resolve(null),
    ipoHoldings.length > 0 ? loadIpoAccountability(ipoHoldings) : Promise.resolve(null),
  ]);

  let intel: Awaited<ReturnType<typeof readIntelSummaries>>;
  try {
    intel = await readIntelSummaries(holdings.map((h) => h.symbol));
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "database_unavailable",
          message: "The brief cache is temporarily unavailable.",
        },
        { status: 503 },
      );
    }
    throw err;
  }

  const themes = new Map<string, Theme>();
  const promoter = [];
  let peWeightedSum = 0;
  let peWeight = 0;
  let coveredValue = 0;
  let indexed = 0;

  for (const h of holdings) {
    const row = intel.get(h.symbol.toUpperCase());
    if (!row) continue;
    indexed++;
    const w = weightOf(h);
    const company = row.company ?? h.symbol;

    if (row.fundamentals?.pe && row.fundamentals.pe > 0 && row.fundamentals.pe < 200) {
      peWeightedSum += row.fundamentals.pe * h.currentValue;
      peWeight += h.currentValue;
      coveredValue += h.currentValue;
    }

    const p = row.fundamentals?.promoter;
    if (p) {
      const selling = p.changeBps !== null && p.changeBps <= -25;
      const pledged = p.pledgePct !== null && p.pledgePct > 0;
      if (selling || pledged) {
        promoter.push({
          ticker: h.symbol.toUpperCase(),
          company,
          latestPct: p.latestPct,
          changeBps: p.changeBps,
          pledgePct: p.pledgePct,
          exposureInr: h.currentValue,
          exposurePct: Math.round(w * 100) / 100,
          message:
            `${company} promoters hold ${p.latestPct.toFixed(2)}%` +
            (p.changeBps !== null && p.changeBps !== 0
              ? `, ${p.changeBps > 0 ? "up" : "down"} ${Math.abs(p.changeBps)} bps over four quarters`
              : ", flat over four quarters") +
            (p.pledgePct !== null && p.pledgePct > 0
              ? `, with ${p.pledgePct.toFixed(2)}% pledged.`
              : ", with no pledge reported."),
        });
      }
    }

    for (const bullet of row.brief?.risk.bullets ?? []) {
      const category = bullet.category as Category;
      const id = category;
      const existing =
        themes.get(id) ??
        ({
          id,
          category,
          label: category,
          shared: false,
          exposureInr: 0,
          exposurePct: 0,
          stockCount: 0,
          stocks: [],
        } satisfies Theme);
      const ticker = h.symbol.toUpperCase();
      // One holding must add its rupee value once per theme. Multiple red-flag
      // bullets in the same category are still real, but counting the position
      // twice would overstate exposure.
      if (!existing.stocks.some((s) => s.ticker === ticker)) {
        existing.exposureInr += h.currentValue;
        existing.stockCount += 1;
        existing.stocks.push({
          ticker,
          company,
          pageNumber: bullet.pageNumber,
          quote: bullet.quote,
          headline: bullet.heading,
          claim: bullet.claim,
          sourceUrl: bullet.sourceUrl || row.brief?.document.sourceUrl || "",
          sourceTitle: bullet.sourceTitle || row.brief?.document.title || "",
          exposureInr: h.currentValue,
          weightPct: Math.round(w * 100) / 100,
        });
      }
      themes.set(id, existing);
    }
  }

  const list = [...themes.values()]
    .map((t) => ({
      ...t,
      exposurePct: Math.round((t.exposureInr / (totalValue || 1)) * 10000) / 100,
      shareOfEquityPct: Math.round((t.exposureInr / (equityValue || 1)) * 10000) / 100,
      shared: t.stockCount >= 2,
    }))
    .sort((a, b) => b.exposureInr - a.exposureInr || b.stockCount - a.stockCount);

  const weightedPe =
    peWeight > 0 ? Math.round((peWeightedSum / peWeight) * 10) / 10 : null;

  // A missing table degrades one section, never the whole response, and never
  // produces a placeholder number.
  const [ledgerResult, ipoResult] = await secondary;
  const ledger = ledgerResult.status === "fulfilled" ? ledgerResult.value : null;
  const ipo = ipoResult.status === "fulfilled" ? ipoResult.value : null;

  const surveillance: HealthSurveillanceRow[] = (parsed.data.surveillance ?? []).map((row) => ({
    symbol: row.symbol.toUpperCase(),
    isin: (row.isin ?? "").toUpperCase(),
    currentValue: row.currentValue,
    weightPct: row.weightPct,
    category: row.category,
    reason: row.reason,
  }));

  const health = buildPortfolioHealth({
    holdings: parsed.data.holdings.map((h) => ({
      symbol: h.symbol.toUpperCase(),
      isin: (h.isin ?? "").toUpperCase(),
      sector: h.sector ?? "UNCLASSIFIED",
      currentValue: h.currentValue,
      weightPct: weightOf(h),
      isEtf: Boolean(h.isEtf),
    })),
    intel,
    ledger,
    ipo,
    surveillance,
  });

  return NextResponse.json(
    {
      totals: {
        totalValue: Math.round(totalValue * 100) / 100,
        equityValue: Math.round(equityValue * 100) / 100,
        holdings: parsed.data.holdings.length,
        equityHoldings: holdings.length,
      },
      coverage: {
        indexed,
        equityHoldings: holdings.length,
        unindexed: Math.max(0, holdings.length - indexed),
      },
      themes: list,
      promoter,
      portfolioPe: {
        pe: weightedPe,
        niftyPe: 22,
        premiumPct:
          weightedPe !== null ? Math.round(((weightedPe - 22) / 22) * 10000) / 100 : null,
        coveredValuePct:
          equityValue > 0 ? Math.round((coveredValue / equityValue) * 10000) / 100 : 0,
      },
      health,
    },
    { headers: { "cache-control": "no-store" } },
  );
}

export type { Theme, ThemeStock };
