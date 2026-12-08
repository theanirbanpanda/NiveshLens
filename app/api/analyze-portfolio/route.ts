import { NextResponse } from "next/server";
import { parseZerodhaHoldings } from "@/lib/parser";
import { computeHoldings, computeRisk } from "@/lib/riskEngine";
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
      { error: "NiveshLens currently reads Zerodha .xlsx exports. Download the holdings statement from Zerodha Console and upload that file." },
      { status: 415 },
    );
  }

  let portfolio;
  try {
    portfolio = parseZerodhaHoldings(Buffer.from(await file.arrayBuffer()));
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

  const equityLike = portfolio.holdings.filter((h) => !h.symbol.toUpperCase().includes("ETF"));
  const unindexed = equityLike
    .map((h) => h.symbol.toUpperCase())
    .filter((s) => !indexed.has(s));

  const risk = computeRisk(portfolio, { unindexedSymbols: unindexed });
  const holdings = computeHoldings(portfolio).map((h) => ({
    ...h,
    indexed: indexed.has(h.symbol.toUpperCase()),
  }));

  return NextResponse.json({
    meta: portfolio.meta,
    holdings,
    risk,
    indexed: [...indexed],
    unindexed,
  });
}
