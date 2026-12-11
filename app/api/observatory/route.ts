import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Serves the artefact written by `npm run eval:observatory`. Like /api/evals,
 * this is a read of persisted proof, not a live sample. If the observatory has
 * not run, the page is told so explicitly.
 */
export async function GET() {
  const file = path.join(process.cwd(), "data", "evals-latest.json");
  if (!fs.existsSync(file)) {
    return NextResponse.json(
      {
        error: "NO_OBSERVATORY",
        message: "data/evals-latest.json does not exist yet. Run `npm run eval:observatory`.",
      },
      { status: 404 },
    );
  }
  try {
    return NextResponse.json(JSON.parse(fs.readFileSync(file, "utf8")), {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      { error: "BAD_OBSERVATORY", message: "data/evals-latest.json is not valid JSON." },
      { status: 500 },
    );
  }
}
