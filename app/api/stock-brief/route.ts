import { NextResponse } from "next/server";
import { generateStockBrief } from "@/lib/agents";
import { AllProvidersFailed } from "@/lib/llm";
import { isDatabaseUnavailable } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  let body: { ticker?: unknown };
  try {
    body = (await request.json()) as { ticker?: unknown };
  } catch {
    return NextResponse.json({ error: "Send JSON: {\"ticker\":\"ASIANPAINT\"}" }, { status: 400 });
  }

  const ticker = typeof body.ticker === "string" ? body.ticker.trim().toUpperCase() : "";
  if (!/^[A-Z0-9&-]{1,20}$/.test(ticker)) {
    return NextResponse.json({ error: "A valid NSE ticker is required." }, { status: 400 });
  }

  try {
    const brief = await generateStockBrief(ticker);
    if (brief.status === "error") {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message:
            "The transcript database is temporarily unavailable, so no brief can be verified right now. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    if (brief.status === "unindexed") {
      return NextResponse.json(
        {
          error: "NOT_INDEXED",
          reason: brief.reason,
          message:
            brief.reason === "etf"
              ? `${ticker} is an ETF and has no earnings call, so no brief is generated.`
              : `No earnings-call transcript is indexed for ${ticker}. NiveshLens will not write a brief from general knowledge, so none is shown.`,
        },
        { status: 404 },
      );
    }
    return NextResponse.json(brief);
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "The transcript database is temporarily unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    if (err instanceof AllProvidersFailed) {
      return NextResponse.json(
        {
          error: "PROVIDERS_UNAVAILABLE",
          message:
            "All three model providers failed or returned invalid JSON. No brief is shown rather than an unverified one.",
        },
        { status: 502 },
      );
    }
    console.error("stock-brief failed", err);
    return NextResponse.json(
      { error: "BRIEF_FAILED", message: "The brief could not be produced." },
      { status: 500 },
    );
  }
}
