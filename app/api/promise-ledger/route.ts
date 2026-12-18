import { NextResponse } from "next/server";
import { z } from "zod";
import { isDatabaseUnavailable } from "@/lib/db";
import { loadPromiseLedger } from "@/lib/promiseLedgerStore";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HoldingSchema = z.object({
  symbol: z.string().max(40).nullish(),
  isin: z.string().max(24).nullish(),
});

const BodySchema = z.object({
  holdings: z.array(HoldingSchema).max(500).default([]),
});

/**
 * POST /api/promise-ledger — verbatim management commitments and their audit
 * status. A single-quarter IPO is shown as "Tracking for next quarter audit",
 * never as delivered or missed.
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "promise-ledger",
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
    .map((h) => ({
      symbol: String(h.symbol ?? "").toUpperCase(),
      isin: String(h.isin ?? "").toUpperCase(),
    }))
    .filter((h) => h.isin);
  if (holdings.length === 0) {
    return NextResponse.json({ error: "No holdings with an ISIN were sent." }, { status: 400 });
  }

  try {
    const result = await loadPromiseLedger(holdings);
    return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "The promise ledger is unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: "PROMISE_LEDGER_FAILED", message: err instanceof Error ? err.message : "Failed." },
      { status: 500 },
    );
  }
}
