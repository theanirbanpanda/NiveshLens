import { NextResponse } from "next/server";
import { ingestOnDemand } from "@/lib/ingestOnDemand";
import { isDatabaseUnavailable } from "@/lib/db";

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
  let body: { ticker?: unknown; force?: unknown };
  try {
    body = (await request.json()) as { ticker?: unknown; force?: unknown };
  } catch {
    return NextResponse.json({ error: "Send JSON: {\"ticker\":\"INFY\"}" }, { status: 400 });
  }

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
      const db = result.error === "database_unavailable";
      return NextResponse.json(result, { status: db ? 503 : 502 });
    }
    return NextResponse.json(result, {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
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
