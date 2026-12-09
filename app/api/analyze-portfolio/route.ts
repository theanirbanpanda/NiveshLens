import { NextResponse } from "next/server";
import { parsePortfolioFile, type ColumnKey } from "@/lib/parser";
import { computeHoldings, computeRisk, reconcile } from "@/lib/riskEngine";
import { indexedTickers } from "@/lib/corpus";
import { isDatabaseUnavailable } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 5 * 1024 * 1024;

const MAPPING_KEYS: ColumnKey[] = [
  "symbol",
  "isin",
  "sector",
  "qty",
  "avgPrice",
  "ltp",
  "investedValue",
  "currentValue",
];

/** Parse the optional mapping/sheet controls sent by the Confirm Columns bar. */
function readControls(form: FormData): {
  sheet?: string;
  mapping?: Partial<Record<ColumnKey, string>>;
} {
  const sheetRaw = form.get("sheet");
  const mappingRaw = form.get("mapping");

  let mapping: Partial<Record<ColumnKey, string>> | undefined;
  if (typeof mappingRaw === "string" && mappingRaw.trim()) {
    try {
      const parsed = JSON.parse(mappingRaw) as Record<string, unknown>;
      const clean: Partial<Record<ColumnKey, string>> = {};
      for (const key of MAPPING_KEYS) {
        const value = parsed[key];
        if (typeof value === "string" && value.trim()) clean[key] = value.trim();
      }
      if (Object.keys(clean).length > 0) mapping = clean;
    } catch {
      // A malformed mapping is ignored; the parser falls back to auto-detection
      // and the UI shows the detected columns again.
    }
  }

  return {
    sheet: typeof sheetRaw === "string" && sheetRaw.trim() ? sheetRaw.trim() : undefined,
    mapping,
  };
}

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
  if (!/\.(xlsx|csv)$/i.test(file.name)) {
    return NextResponse.json(
      {
        error:
          "NiveshLens reads .xlsx and .csv holdings files. Export your holdings from your broker and upload that file.",
      },
      { status: 415 },
    );
  }

  const controls = readControls(form);

  let parsed;
  try {
    parsed = await parsePortfolioFile(Buffer.from(await file.arrayBuffer()), {
      filename: file.name,
      sheet: controls.sheet,
      mapping: controls.mapping,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not read this holdings file." },
      { status: 422 },
    );
  }

  // Never badge every holding "unindexed" because Postgres was unreachable.
  // The UI shows an honest retry banner instead.
  let indexed: Set<string>;
  try {
    indexed = await indexedTickers();
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message:
            "Your file was read, but the transcript database is unavailable, so earnings-radar status cannot be verified. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    throw err;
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
