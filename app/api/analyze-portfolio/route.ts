import { NextResponse } from "next/server";
import { parsePortfolioFile, type ColumnKey } from "@/lib/parser";
import { computeHoldings, computeRisk, reconcile } from "@/lib/riskEngine";
import {
  computeSurveillance,
  instrumentsForHoldings,
  resolveHoldings,
} from "@/lib/instrumentResolver";
import { indexedTickers } from "@/lib/corpus";
import { fundamentalsForTickers } from "@/lib/stockIntel";
import { isDatabaseUnavailable } from "@/lib/db";
import { fetchLiveQuotes, quoteDate } from "@/lib/liveQuotes";
import { applyPrices, repriceFromLatestClose } from "@/lib/marketReprice";
import { enforceRateLimit } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Vercel's serverless payload ceiling is 4.5 MB including multipart overhead.
const MAX_BYTES = 4 * 1024 * 1024;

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
  const limited = await enforceRateLimit(request, {
    scope: "analyze-portfolio",
    perMinute: 10,
    perDayIp: 80,
    globalGroup: "compute",
    globalPerDay: 500,
  });
  if (limited) return limited;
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
    return NextResponse.json({ error: "File is larger than 4 MB." }, { status: 413 });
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
  // The UI tags the bundled sample so the identity bar can label it as such.
  // Anything else is a user upload, and the server never trusts the client for
  // the numbers — only for this cosmetic label.
  const source: "sample" | "upload" = form.get("source") === "sample" ? "sample" : "upload";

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

  // Identity metadata the workspace header renders. The file name comes from
  // the multipart part; client id and statement date come from the banner the
  // parser read, and stay absent when the file does not print them.
  parsed.meta.fileName = file.name;
  parsed.meta.source = source;

  // Resolve every row against the canonical instrument master: ISIN first,
  // then symbol, then a suffix-stripped symbol (`GOLDIETF-E` -> `GOLDIETF`).
  // This happens before indexing checks so aliases cannot be badged unindexed.
  let instruments: Awaited<ReturnType<typeof instrumentsForHoldings>>;
  try {
    instruments = await instrumentsForHoldings(parsed.holdings);
  } catch (err) {
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message:
            "Your file was read, but the instrument master is unavailable, so ISIN resolution and surveillance exposure cannot be verified. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    throw err;
  }
  const resolved = resolveHoldings(parsed.holdings, instruments);
  parsed.holdings = resolved.holdings.map(({ instrument: _instrument, ...holding }) => holding);

  // Prices, index status and fundamentals are independent of each other and
  // of the price fallback, so fetch them in one round-trip instead of four
  // sequential waits on every sample/upload load.
  const [quotesResult, indexedResult, fundamentalsResult] = await Promise.allSettled([
    fetchLiveQuotes(parsed.holdings.map((h) => h.symbol)),
    indexedTickers(),
    fundamentalsForTickers(parsed.holdings.filter((h) => !h.isEtf).map((h) => h.symbol)),
  ]);

  // Prices: a live intraday quote first, then the newest stored close, then the
  // file's own column. `symbol` is already the canonical NSE symbol here, so no
  // second resolution is needed. Uploads are repriced too — the statement date
  // the file prints is its snapshot date, not the day the value is true.
  let repriced = false;
  if (quotesResult.status === "fulfilled" && quotesResult.value.size > 0) {
    const quotes = quotesResult.value;
    const live = applyPrices(parsed.holdings, (h) => quotes.get(h.symbol)?.ltp);
    if (live.priced > 0) {
      parsed.holdings = live.holdings;
      parsed.meta.asOfDate = quoteDate(quotes);
      repriced = true;
    }
  }

  if (!repriced) {
    try {
      const eod = await repriceFromLatestClose(parsed.holdings);
      if (eod) {
        parsed.holdings = eod.holdings;
        parsed.meta.asOfDate = eod.asOfDate;
        repriced = true;
      }
    } catch {
      // Keep the prices printed in the file.
    }
  }

  // The file's summary block describes its own prices, so its price-dependent
  // totals no longer reconcile. Keep the invested total, which is cost basis
  // and still checks the parse.
  if (repriced && parsed.meta.brokerSummary) {
    const { invested } = parsed.meta.brokerSummary;
    parsed.meta.brokerSummary = invested === undefined ? undefined : { invested };
  }

  // Never badge every holding "unindexed" because Postgres was unreachable.
  // The UI shows an honest retry banner instead.
  if (indexedResult.status === "rejected") {
    const err = indexedResult.reason;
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
  const indexed = indexedResult.value;

  const unindexed = parsed.holdings
    .filter((h) => !h.isEtf)
    .map((h) => h.symbol.toUpperCase())
    .filter((s) => !indexed.has(s));

  if (fundamentalsResult.status === "rejected") {
    const err = fundamentalsResult.reason;
    if (isDatabaseUnavailable(err)) {
      return NextResponse.json(
        {
          status: "error",
          error: "DATABASE_UNAVAILABLE",
          detail: "database_unavailable",
          message:
            "Your file was read, but cached fundamentals are unavailable, so the P/E and promoter checks cannot run. Retry in a moment.",
        },
        { status: 503 },
      );
    }
    throw err;
  }
  const fundamentals = fundamentalsResult.value;

  const risk = reconcile(
    computeRisk(parsed.holdings, { unindexedSymbols: unindexed, fundamentals }),
    parsed.meta.brokerSummary,
  );
  const computedHoldings = computeHoldings(parsed.holdings);
  const holdings = computedHoldings.map((h) => ({
    ...h,
    indexed: indexed.has(h.symbol.toUpperCase()),
  }));

  // Live surveillance exposure: ASM/GSM flag and trade-to-trade series, in
  // rupees and as a share of total portfolio value. Deterministic, no model.
  risk.surveillance = computeSurveillance(
    computedHoldings.map((h) => ({
      symbol: h.symbol,
      isin: h.isin || instruments.get(h.symbol.toUpperCase())?.isin || "",
      currentValue: h.currentValue,
      weightPct: h.weightPct,
    })),
    instruments,
  );

  return NextResponse.json({
    meta: parsed.meta,
    holdings,
    risk,
    indexed: [...indexed],
    unindexed,
  });
}
