import { NextResponse } from "next/server";
import { isDatabaseUnavailable } from "@/lib/db";
import { loadIpoAccountability } from "@/lib/ipoAccountability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  holdings?: Array<{ symbol?: string; isin?: string; currentValue?: number }>;
}

/**
 * POST /api/ipo-accountability — Reg-32 Annex A rows and lock-in overhang.
 * The arithmetic is recomputed from stored shares/price/ADV; no model.
 */
export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Send JSON with a holdings array." }, { status: 400 });
  }
  const holdings = (Array.isArray(body.holdings) ? body.holdings : [])
    .map((h) => ({
      symbol: String(h.symbol ?? "").toUpperCase(),
      isin: String(h.isin ?? "").toUpperCase(),
      currentValue: Number(h.currentValue ?? 0),
    }))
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
