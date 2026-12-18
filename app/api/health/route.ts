import { NextResponse } from "next/server";
import { pingDatabase } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Liveness probe for uptime checks. Pings Postgres with a tiny read and
 * reports the deployed commit so an incident can be tied to a release.
 */
export async function GET() {
  const commit =
    process.env.VERCEL_GIT_COMMIT_SHA ??
    process.env.GITHUB_SHA ??
    process.env.VERCEL_GIT_COMMIT_REF ??
    "unknown";

  try {
    await pingDatabase();
    return NextResponse.json(
      { status: "ok", database: "ok", commit },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { status: "error", database: "unavailable", commit },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
