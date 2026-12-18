import { NextResponse } from "next/server";
import { z } from "zod";
import { isDatabaseUnavailable } from "@/lib/db";
import { loadIpoAccountability } from "@/lib/ipoAccountability";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HoldingSchema = z.object({
  symbol: z.string().max(40).nullish(),
  isin: z.string().max(24).nullish(),
  currentValue: z
    .union([z.number().finite(), z.string().max(40)])
    .nullish(),
});

const BodySchema = z.object({
  holdings: z.array(HoldingSchema).max(500).default([]),
});

/**
 * POST /api/ipo-accountability — Reg-32 Annex A rows and lock-in overhang.
 * The arithmetic is recomputed from stored shares/price/ADV; no model.
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "ipo-accountability",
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

  const holdings = parsed.data.holdings
    .map((h) => {
      const rawValue = typeof h.currentValue === "number" ? h.currentValue : Number(h.currentValue ?? 0);
      return {
        symbol: String(h.symbol ?? "").toUpperCase(),
        isin: String(h.isin ?? "").toUpperCase(),
        currentValue: Number.isFinite(rawValue) ? rawValue : 0,
      };
    })
    .filter((h) => h.isin);
  if (holdings.length === 0) {
    return NextResponse.json({ error: "No holdings with an ISIN were sent." }, { status: 400 });
  }

  try {
    const result = await loadIpoAccountability(holdings);
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "IPO accountability data is unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "IPO_ACCOUNTABILITY_FAILED", message: err instanceof Error ? err.message : "Failed." },
      { status: 500 },
    );
  }
}
