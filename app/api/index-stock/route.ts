import { NextResponse } from "next/server";
import { ingestOnDemand } from "@/lib/ingestOnDemand";
import { isDatabaseUnavailable } from "@/lib/db";
import { readJsonBody, isBodyTooLarge } from "@/lib/http";
import { dailyBudgetResponse, enforceRateLimit, isDailyBudgetFailure } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Cache-first on-demand indexing.
 *
 * The first call for a real, non-indexed stock does the full pipeline and can
 * take a minute; later calls are a primary-key read from `brief_cache`.
 * Auto-scan concurrency is capped at two inside `ingestOnDemand`.
 */
export async function POST(request: Request) {
  const limited = await enforceRateLimit(request, {
    scope: "index-stock",
    perMinute: 15,
    perDayIp: 150,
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
    return NextResponse.json({ error: "Send JSON: {\"ticker\":\"INFY\"}" }, { status: 400 });
  }
  const body = (json && typeof json === "object" ? json : {}) as { ticker?: unknown; force?: unknown };

  const ticker = typeof body.ticker === "string" ? body.ticker.trim().toUpperCase() : "";
  if (!/^[A-Z0-9&-]{1,20}$/.test(ticker)) {
    return NextResponse.json({ error: "A valid NSE ticker is required." }, { status: 400 });
  }

  try {
    const result = await ingestOnDemand(ticker, { force: body.force === true });
    if (result.status === "unsupported") {
      return NextResponse.json(result, { status: 400 });
    }
    if (result.status === "error") {
      if (isDailyBudgetFailure(result.error)) return dailyBudgetResponse();
      const db = result.error === "database_unavailable";
      if (!db) console.error("index-stock ingestion failed", ticker, result.error);
      return NextResponse.json(
        db
          ? {
              ...result,
              error: "database_unavailable",
              message: "The transcript database is temporarily unavailable. Retry in a moment.",
            }
          : {
              ...result,
              error: "index_failed",
              message: "This stock could not be indexed.",
            },
        { status: db ? 503 : 502 },
      );
    }
    return NextResponse.json(result, {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    if (isDailyBudgetFailure(err)) {
      return dailyBudgetResponse();
    }
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "database_unavailable",
          message: "The transcript database is temporarily unavailable. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    console.error("index-stock failed", err);
    return NextResponse.json(
      { status: "error", error: "index_failed", message: "This stock could not be indexed." },
      { status: 500 },
    );
  }
}
