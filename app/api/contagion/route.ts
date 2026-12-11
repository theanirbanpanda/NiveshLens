import { NextResponse } from "next/server";
import { isDatabaseUnavailable } from "@/lib/db";
import { loadRiskGraphs } from "@/lib/riskGraph";
import { computeContagion, type ContagionHolding } from "@/lib/contagionEngine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  holdings?: Array<{
    symbol?: string;
    isin?: string;
    sector?: string;
    currentValue?: number;
    weightPct?: number;
    isEtf?: boolean;
  }>;
}

/**
 * POST /api/contagion — zero-LLM true-exposure clusters and five macro shocks.
 * Every rupee is portfolio value × a stored, quote-locked edge weight.
 */
export async function POST(request: Request) {
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: "Send JSON with a holdings array." }, { status: 400 });
  }
  const raw = Array.isArray(body.holdings) ? body.holdings : [];
  const holdings: ContagionHolding[] = raw
    .filter((h) => typeof h.currentValue === "number" && Number.isFinite(h.currentValue) && h.currentValue > 0)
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
    const graphs = await loadRiskGraphs(holdings.map((h) => h.isin).filter(Boolean));
    const edgeMap = new Map(
      [...graphs.values()].map((g) => [g.isin.toUpperCase(), g.edges] as const),
    );
    const result = computeContagion(holdings, edgeMap);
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
