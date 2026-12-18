import { NextResponse } from "next/server";
import { readBriefCache } from "@/lib/stockIntel";
import { ingestOnDemand } from "@/lib/ingestOnDemand";
import { AllProvidersFailed } from "@/lib/llm";
import { isDatabaseUnavailable } from "@/lib/db";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import {
  DAILY_BUDGET_MESSAGE,
  dailyBudgetResponse,
  enforceRateLimit,
  isDailyBudgetFailure,
} from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Deep-dive brief.
 *
 * Cache-first by design: `scripts/precompute-briefs.ts` writes `brief_cache`
 * with the verified brief, fundamentals and recent announcements, so opening a
 * drawer is a primary-key read. Only a genuinely uncached stock pays for the
 * full pipeline.
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "stock-brief",
    perMinute: 30,
    perDayIp: 300,
    globalGroup: "llm",
    globalPerDay: 500,
  });
  if (limited) return limited;
  let json: unknown;
  try {
    json = await readJsonBody(request);
  } catch (err) {
    if (isBodyTooLarge(err)) {
      return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
    }
    return NextResponse.json({ error: "Send JSON: {\"ticker\":\"ASIANPAINT\"}" }, { status: 400 });
  }
  const body = (json && typeof json === "object" ? json : {}) as { ticker?: unknown };

  const ticker = typeof body.ticker === "string" ? body.ticker.trim().toUpperCase() : "";
  if (!/^[A-Z0-9&-]{1,20}$/.test(ticker)) {
    return NextResponse.json({ error: "A valid NSE ticker is required." }, { status: 400 });
  }

  try {
    const cached = await readBriefCache(ticker);
    if (cached?.payload.brief) {
      return NextResponse.json(
        {
          ...cached.payload.brief,
          fundamentals: cached.payload.fundamentals,
          announcements: cached.payload.announcements,
          filings: cached.payload.filings,
          source: cached.payload.source,
          cached: true,
          cachedAt: cached.payload.cachedAt,
        },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const result = await ingestOnDemand(ticker);
    if (result.status === "unsupported") {
      return NextResponse.json(
        {
          error: "NOT_INDEXED",
          reason: result.error,
          message:
            result.error === "etf_has_no_earnings_call"
              ? `${ticker} is an ETF and has no earnings call, so no brief is generated.`
              : `No earnings-call transcript is available for ${ticker}.`,
        },
        { status: 404 },
      );
    }
    if (result.status === "error") {
      if (isDailyBudgetFailure(result.error)) return dailyBudgetResponse();
      const db = result.error === "database_unavailable";
      if (!db) console.error("stock-brief ingestion failed", ticker, result.error);
      return NextResponse.json(
        db
          ? {
              status: "error",
              error: "DATABASE_UNAVAILABLE",
              detail: "database_unavailable",
              message: "The transcript database is temporarily unavailable. Retry in a moment.",
            }
          : {
              status: "error",
              error: "BRIEF_FAILED",
              message: "The stock could not be indexed, so no brief is shown rather than an unverified one.",
            },
        { status: db ? 503 : 502 },
      );
    }
    if (!result.brief) {
      if (isDailyBudgetFailure([result.error, ...(result.warnings ?? [])].join("\n"))) {
        return NextResponse.json(
          {
            status: "error",
            error: "DAILY_BUDGET_EXCEEDED",
            message: DAILY_BUDGET_MESSAGE,
            fundamentals: result.fundamentals ?? null,
            announcements: result.announcements ?? [],
            warnings: result.warnings ?? [],
          },
          { status: 429, headers: { "cache-control": "no-store" } },
        );
      }
      return NextResponse.json(
        {
          error: "NO_FILING_AVAILABLE",
          status: result.status,
          message:
            result.status === "no_filing_available"
              ? `No transcript or investor presentation was available for ${ticker}, so no brief can be verified.`
              : `The filing for ${ticker} was indexed, but the model chain could not produce a verified brief. Fundamentals are still shown.`,
          fundamentals: result.fundamentals,
          announcements: result.announcements,
          warnings: result.warnings,
        },
        { status: 404 },
      );
    }

    return NextResponse.json(
      {
        ...result.brief,
        fundamentals: result.fundamentals,
        announcements: result.announcements,
        cached: false,
      },
      { headers: { "cache-control": "no-store" } },
    );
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
    if (isDailyBudgetFailure(err)) {
      return dailyBudgetResponse();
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
