import { NextResponse } from "next/server";
import { z } from "zod";
import { isDatabaseUnavailable } from "@/lib/db";
import { computeContagionForHoldings } from "@/lib/contagionService";
import type { ContagionHolding } from "@/lib/contagionEngine";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HoldingSchema = z.object({
  symbol: z.string().max(40).nullish(),
  isin: z.string().max(24).nullish(),
  sector: z.string().max(80).nullish(),
  currentValue: z.number().finite().nullish(),
  weightPct: z.number().finite().nullish(),
  isEtf: z.boolean().nullish(),
});

const BodySchema = z.object({
  holdings: z.array(HoldingSchema).max(500).default([]),
});

/**
 * POST /api/contagion — zero-LLM true-exposure clusters and five macro shocks.
 * Every rupee is portfolio value × a stored, quote-locked edge weight.
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "contagion",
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
    return NextResponse.json({ error: "Send JSON with a holdings array." }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid holdings payload.", detail: parsed.error.issues[0]?.message },
      { status: 400 },
    );
  }

  const holdings: ContagionHolding[] = parsed.data.holdings
    .filter(
      (h): h is typeof h & { currentValue: number } =>
        typeof h.currentValue === "number" && Number.isFinite(h.currentValue) && h.currentValue > 0,
    )
    .map((h) => ({
      symbol: String(h.symbol ?? "").toUpperCase(),
      isin: String(h.isin ?? "").toUpperCase(),
      sector: String(h.sector ?? "UNCLASSIFIED"),
      currentValue: Number(h.currentValue),
      weightPct: Number(h.weightPct ?? 0),
      isEtf: Boolean(h.isEtf),
    }))
    .filter((h) => h.symbol.length > 0);

  if (holdings.length === 0) {
    return NextResponse.json({ error: "No holdings with a current value were sent." }, { status: 400 });
  }

  try {
    const result = await computeContagionForHoldings(holdings);
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "The dependency graph is unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "CONTAGION_FAILED", message: err instanceof Error ? err.message : "Contagion failed." },
      { status: 500 },
    );
  }
}
