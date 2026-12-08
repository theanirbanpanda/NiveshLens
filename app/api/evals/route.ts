import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves the artefact written by `npm run eval`. There is no live computation
 * here on purpose: the proof page must show the same numbers the harness
 * produced, not a fresh sample.
 */
export async function GET() {
  const file = path.join(process.cwd(), "evals", "results.json");
  if (!fs.existsSync(file)) {
    return NextResponse.json(
      { error: "NO_RESULTS", message: "evals/results.json does not exist yet. Run `npm run eval`." },
      { status: 404 },
    );
  }
  try {
    return NextResponse.json(JSON.parse(fs.readFileSync(file, "utf8")), {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "BAD_RESULTS", message: "results.json is not valid JSON." }, { status: 500 });
  }
}
