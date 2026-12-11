import { NextResponse } from "next/server";
import { buildDemoPortfolio } from "@/lib/demoPortfolio";
import { isDatabaseUnavailable } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/demo-portfolio — anonymised DEMO-USER showcase, no personal data. */
export async function GET() {
  try {
    const payload = await buildDemoPortfolio();
    return NextResponse.json(payload, { headers: { "cache-control": "no-store" } });
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message: "The demo needs the instrument/price database. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { status: "error", error: "DEMO_UNAVAILABLE", message: err instanceof Error ? err.message : "Demo unavailable." },
      { status: 500 },
    );
  }
}
