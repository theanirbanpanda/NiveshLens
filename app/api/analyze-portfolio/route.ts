import { NextResponse } from "next/server";
import { parseZerodhaFile } from "@/lib/parser";
import { computeHoldings, computeRisk, reconcile } from "@/lib/riskEngine";
import { indexedTickers } from "@/lib/corpus";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 5 * 1024 * 1024;

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Send the holdings file as multipart/form-data field 'file'." }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "No file uploaded. Expected field 'file'." }, { status: 400 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "The uploaded file is empty." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File is larger than 5 MB." }, { status: 413 });
  }
  if (!/\.xlsx$/i.test(file.name)) {
    return NextResponse.json(
      {
        error:
          "NiveshLens currently reads Zerodha .xlsx exports. Download the holdings statement from Zerodha Console and upload that file.",
      },
      { status: 415 },
    );
  }

  let parsed;
  try {
    parsed = parseZerodhaFile(Buffer.from(await file.arrayBuffer()));
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not read this workbook." },
      { status: 422 },
    );
  }

  // The portfolio maths must succeed even if the corpus is unreachable, so a
  // database error downgrades to "nothing indexed" rather than a failed upload.
  let indexed = new Set<string>();
  try {
    indexed = await indexedTickers();
  } catch {
    indexed = new Set<string>();
  }

  const unindexed = parsed.holdings
    .filter((h) => !h.isEtf)
    .map((h) => h.symbol.toUpperCase())
    .filter((s) => !indexed.has(s));

  const risk = reconcile(computeRisk(parsed.holdings, { unindexedSymbols: unindexed }), parsed.meta.brokerSummary);
  const holdings = computeHoldings(parsed.holdings).map((h) => ({
    ...h,
    indexed: indexed.has(h.symbol.toUpperCase()),
  }));

  return NextResponse.json({
    meta: parsed.meta,
    holdings,
    risk,
    indexed: [...indexed],
    unindexed,
  });
}
