"use client";

import { useEffect, useRef, useState } from "react";
import type { ColumnKey } from "@/lib/parser";
import type { HoldingComputed, HoldingsFileMeta, RiskReport } from "@/lib/types";

/* ------------------------------------------------------------------ types */

type ApiHolding = HoldingComputed & { indexed: boolean };

interface AnalyzeResponse {
  meta: HoldingsFileMeta;
  holdings: ApiHolding[];
  risk: RiskReport;
  indexed: string[];
  unindexed: string[];
}

interface VerifiedBullet {
  heading: string;
  claim: string;
  quote: string;
  pageNumber: number;
  claimedPageNumber: number;
  pageMatched: boolean;
  sourceUrl: string;
  sourceTitle: string;
}

interface AgentRun {
  bullets: VerifiedBullet[];
  dropped: Array<{ reason: string; claim: string; quote: string; pageNumber: number }>;
  provider: string | null;
  latencyMs: number;
  error?: string;
}

interface StockBrief {
  status: "ok";
  ticker: string;
  document: {
    company: string;
    quarter: string;
    title: string;
    sourceUrl: string;
    pages: number;
    chunkCount: number;
  };
  growth: AgentRun;
  risk: AgentRun;
  totals: { verified: number; dropped: number; pageMismatches: number };
  provider: string | null;
  latencyMs: number;
}

interface Citation {
  quote: string;
  pageNumber: number;
  claimedPageNumber: number;
  pageMatched: boolean;
  sourceUrl: string;
}

interface AskResult {
  status: "refused" | "answered" | "insufficient" | "not_indexed" | "error";
  answer: string;
  citations: Citation[];
  detail?: string;
  provider?: string;
  latencyMs?: number;
}

interface ApiError {
  error?: string;
  message?: string;
  detail?: string;
  status?: string;
}

/* -------------------------------------------------------------- formatting */

const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const money2 = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const pctFmt = (n: number) => `${n >= 0 ? "" : "−"}${Math.abs(n).toFixed(2)}%`;
const signedMoney = (n: number) => `${n >= 0 ? "+" : "−"}${money.format(Math.abs(n))}`;
const tone = (n: number) => (n >= 0 ? "text-emerald-400" : "text-rose-400");

const SECTOR_COLORS = [
  "#2f9e83",
  "#2d8f9e",
  "#4f7fb8",
  "#7c7fb0",
  "#a36c8a",
  "#b07a3c",
  "#6f8f4a",
  "#4a7f96",
  "#9a5b64",
  "#64748b",
];

function isDatabaseFailure(res: Response, json: ApiError): boolean {
  return res.status === 503 || json.detail === "database_unavailable" || json.error === "DATABASE_UNAVAILABLE";
}

/* ------------------------------------------------------------------- page */

export default function HomePage() {
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<"db" | "generic">("generic");
  const [dragging, setDragging] = useState(false);
  const [openTicker, setOpenTicker] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function analyze(
    file: File,
    controls?: { sheet?: string; mapping?: Partial<Record<ColumnKey, string>> },
  ) {
    setBusy(true);
    setError(null);
    setOpenTicker(null);
    setLastFile(file);
    try {
      const form = new FormData();
      form.append("file", file);
      if (controls?.sheet) form.append("sheet", controls.sheet);
      if (controls?.mapping) form.append("mapping", JSON.stringify(controls.mapping));
      const res = await fetch("/api/analyze-portfolio", { method: "POST", body: form });
      const json = (await res.json()) as AnalyzeResponse & ApiError;
      if (!res.ok) {
        setErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
        throw new Error(
          json.message ??
            (isDatabaseFailure(res, json)
              ? "The transcript database is unavailable. Retry in a moment."
              : json.error ?? "Could not analyse this file."),
        );
      }
      setPendingFile(file);
      setData(json);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "Could not analyse this file.");
    } finally {
      setBusy(false);
    }
  }

  async function loadSample() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/sample-zerodha.xlsx");
      if (!res.ok) throw new Error("Sample file could not be loaded.");
      const blob = await res.blob();
      await analyze(new File([blob], "sample-zerodha.xlsx"));
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "Sample file could not be loaded.");
      setErrorKind("generic");
    }
  }

  return (
    <div className="pt-10 sm:pt-14">
      {/* hero */}
      <section className="mx-auto max-w-3xl text-center">
        <p className="mb-3 text-[11px] font-medium uppercase tracking-[0.2em] text-emerald-400">
          Portfolio risk checkup · Earnings radar
        </p>
        <h1 className="text-balance text-3xl font-semibold tracking-tight text-slate-100 sm:text-5xl">
          Own your stocks with open eyes.
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-pretty text-sm leading-relaxed text-slate-400 sm:text-base">
          AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors—zero stock
          tips, zero guesswork.
        </p>
      </section>

      {/* upload */}
      <section className="mx-auto mt-8 max-w-2xl sm:mt-10">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) void analyze(file);
          }}
          className={`rounded-2xl border-2 border-dashed bg-[#121821] px-4 py-7 text-center transition sm:px-6 sm:py-9 ${
            dragging ? "border-emerald-400/60 bg-emerald-400/5" : "border-white/10"
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.csv"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void analyze(file);
              e.target.value = "";
            }}
          />
          <p className="text-sm font-medium text-slate-200">Drop a holdings .xlsx or .csv here</p>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
            Zerodha exports work immediately. Other broker files get a one-tap column confirmation before the
            maths runs. Files are parsed in memory and never stored.
          </p>
          <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:justify-center">
            <button
              onClick={() => inputRef.current?.click()}
              disabled={busy}
              className="min-h-11 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-white/20 hover:bg-white/10 disabled:opacity-50"
            >
              {busy ? "Reading…" : "Choose file"}
            </button>
            <button
              onClick={() => void loadSample()}
              disabled={busy}
              className="min-h-11 rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-50"
            >
              Load Sample Portfolio
            </button>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className={`mt-4 rounded-2xl border px-4 py-3 text-sm ${
              errorKind === "db"
                ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                : "border-rose-400/30 bg-rose-400/10 text-rose-200"
            }`}
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="font-medium">
                  {errorKind === "db" ? "Database unavailable" : "Could not load this file"}
                </p>
                <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{error}</p>
              </div>
              {lastFile && (
                <button
                  onClick={() => void analyze(lastFile)}
                  disabled={busy}
                  className="min-h-10 shrink-0 rounded-xl border border-amber-300/40 bg-amber-300/10 px-4 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-300/20 disabled:opacity-50"
                >
                  Retry
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {data && data.meta.autoMapped && pendingFile && (
        <ConfirmColumns
          key={`${data.meta.sheetName}:${data.meta.mappingSource}`}
          data={data}
          busy={busy}
          onConfirm={(mapping) => void analyze(pendingFile, { sheet: data.meta.sheetName, mapping })}
          onDismiss={() => setData({ ...data, meta: { ...data.meta, autoMapped: false } })}
        />
      )}

      {/* A non-Zerodha mapping is never trusted silently: the report stays
          hidden until the user confirms the columns or accepts the auto-map. */}
      {data && !data.meta.autoMapped && (
        <Report data={data} openTicker={openTicker} setOpenTicker={setOpenTicker} />
      )}
    </div>
  );
}

/* ------------------------------------------------------ confirm columns */

const CONFIRM_FIELDS: Array<{ key: ColumnKey; label: string; required: boolean }> = [
  { key: "symbol", label: "Symbol / company", required: true },
  { key: "qty", label: "Quantity", required: true },
  { key: "avgPrice", label: "Average buy price", required: false },
  { key: "ltp", label: "Current price", required: false },
  { key: "investedValue", label: "Invested value", required: false },
  { key: "currentValue", label: "Current value", required: false },
  { key: "sector", label: "Sector", required: false },
  { key: "isin", label: "ISIN", required: false },
];

function ConfirmColumns({
  data,
  busy,
  onConfirm,
  onDismiss,
}: {
  data: AnalyzeResponse;
  busy: boolean;
  onConfirm: (mapping: Partial<Record<ColumnKey, string>>) => void;
  onDismiss: () => void;
}) {
  const headers = data.meta.headers ?? [];
  const [mapping, setMapping] = useState<Partial<Record<ColumnKey, string>>>(data.meta.mapping ?? {});

  const pricePairOk =
    (mapping.avgPrice && mapping.ltp) || (mapping.investedValue && mapping.currentValue);
  const canConfirm = Boolean(mapping.symbol && mapping.qty && pricePairOk && !busy);

  return (
    <section className="mx-auto mt-5 max-w-3xl rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-amber-300">Confirm columns to see the risk report</p>
          <p className="mt-1 break-words text-xs leading-relaxed text-slate-400">
            Read <span className="money">{data.meta.rowCount}</span> holdings from “{data.meta.sheetName}”. This
            is not a Zerodha export, so columns were auto-mapped — check them before trusting the numbers.{" "}
            {data.meta.mappingSource === "model"
              ? "Only the header row and value shapes (no cell contents) were sent to the model to infer the mapping."
              : "Nothing is sent to a model; this preview stays in your browser."}
          </p>
        </div>
        <button
          onClick={onDismiss}
          className="shrink-0 rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-white/20 hover:text-slate-100"
        >
          Looks right — show report
        </button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {CONFIRM_FIELDS.map((field) => (
          <label key={field.key} className="block min-w-0 text-[11px] font-medium text-slate-400">
            <span className="block truncate">
              {field.label}
              {field.required ? <span className="text-rose-400"> *</span> : null}
            </span>
            <select
              value={mapping[field.key] ?? ""}
              onChange={(e) =>
                setMapping((prev) => {
                  const next = { ...prev };
                  if (e.target.value) next[field.key] = e.target.value;
                  else delete next[field.key];
                  return next;
                })
              }
              className="mt-1 w-full min-w-0 rounded-lg border border-white/10 bg-[#0B0F14] px-2 py-2 text-xs text-slate-200 outline-none focus:border-emerald-400/60"
            >
              <option value="">— not in file —</option>
              {headers.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        <button
          onClick={() => onConfirm(mapping)}
          disabled={!canConfirm}
          className="min-h-11 rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-40"
        >
          {busy ? "Recomputing…" : "Confirm Columns"}
        </button>
        <span className="text-[11px] leading-relaxed text-slate-500">
          {canConfirm
            ? "Required: symbol, quantity, and either (avg price + current price) or (invested + current value)."
            : "Pick symbol, quantity and a price pair to enable confirmation."}
        </span>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- report */

function Report({
  data,
  openTicker,
  setOpenTicker,
}: {
  data: AnalyzeResponse;
  openTicker: string | null;
  setOpenTicker: (t: string | null) => void;
}) {
  const { risk, holdings, meta } = data;
  const colorFor = (sector: string) => {
    const idx = risk.sectors.findIndex((s) => s.sector === sector);
    return SECTOR_COLORS[(idx < 0 ? 0 : idx) % SECTOR_COLORS.length];
  };

  return (
    <div className="mt-10 space-y-7 sm:space-y-10">
      {/* file provenance */}
      <div className="flex flex-col gap-2 text-xs text-slate-500 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <span className="break-words">
          Parsed <strong className="font-medium text-slate-300">“{meta.sheetName}”</strong> · {meta.rowCount}{" "}
          holdings ·{" "}
          {meta.mappingSource === "zerodha"
            ? "Zerodha export"
            : `${meta.format.toUpperCase()} · ${meta.mappingSource} mapping`}
        </span>
        <span
          className={`w-fit rounded-full px-2.5 py-1 ${
            risk.reconciliation.ok === false
              ? "bg-amber-400/10 text-amber-300"
              : risk.reconciliation.ok === true
                ? "bg-emerald-400/10 text-emerald-300"
                : "bg-white/5 text-slate-400"
          }`}
        >
          {risk.reconciliation.ok === false
            ? "Totals differ from file summary"
            : risk.reconciliation.ok === true
              ? "Reconciled with file summary"
              : "No file summary to reconcile"}
        </span>
      </div>

      {/* KPI cards: 2x2 mobile, 4 desktop */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Total value">
          <p className="money text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            {money.format(risk.totals.currentValue)}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            {risk.totals.holdingsCount} holdings · <span className="money">{money.format(risk.totals.invested)}</span>{" "}
            invested
          </p>
        </Kpi>

        <Kpi label="Overall P&L">
          <p className={`money text-xl font-semibold tracking-tight sm:text-2xl ${tone(risk.totals.pnl)}`}>
            {signedMoney(risk.totals.pnl)}
          </p>
          <p className={`money mt-1 text-[11px] font-medium ${tone(risk.totals.pnl)}`}>
            {pctFmt(risk.totals.pnlPct)} on cost
          </p>
        </Kpi>

        <Kpi label="Top-2 stock concentration">
          <p className="money text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            {risk.concentration.top2StockConcentrationPct.toFixed(1)}%
          </p>
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">
            {risk.concentration.top2Stocks.map((s) => `${s.symbol} ${s.weightPct.toFixed(1)}%`).join(" · ") ||
              "No equity holdings"}
          </p>
        </Kpi>

        <Kpi label={`15% drop · ${risk.stress15Pct.worstSector}`}>
          <p className="money text-xl font-semibold tracking-tight text-rose-400 sm:text-2xl">
            −{money.format(risk.stress15Pct.lossInr)}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            <span className="money">{risk.stress15Pct.lossPctOfPortfolio.toFixed(2)}%</span> of total value ·{" "}
            <span className="money">{risk.concentration.topSectorWeightPct.toFixed(1)}%</span> of equity in top
            sector
          </p>
        </Kpi>
      </section>

      {/* sector concentration */}
      <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
        <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Sector concentration</h2>
          <span className="money text-[11px] text-slate-500">
            {risk.sectors.length} sectors · HHI {risk.concentration.hhi.toFixed(3)} · ETFs excluded
          </span>
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          Sector % is a share of <strong className="text-slate-300">equity only</strong>. Stress ₹ loss is a
          share of <strong className="text-slate-300">total</strong> portfolio value (equity{" "}
          <span className="money">{risk.denominators.equitySharePct.toFixed(1)}%</span> · ETFs{" "}
          <span className="money">{risk.denominators.etfSharePct.toFixed(1)}%</span>).
        </p>

        <ul className="mt-5 space-y-4">
          {risk.sectors.map((s) => {
            const stress = risk.stress15Pct.perSector.find((p) => p.sector === s.sector);
            return (
              <li key={s.sector} className="min-w-0">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 break-words text-xs font-medium text-slate-200">{s.sector}</span>
                  <span className="money shrink-0 text-xs text-slate-300">
                    {s.weightOfEquityPct.toFixed(2)}%
                  </span>
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-white/5">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.min(100, s.weightOfEquityPct)}%`,
                      backgroundColor: colorFor(s.sector),
                    }}
                  />
                </div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                  <span>
                    <span className="money">{s.weightOfPortfolioPct.toFixed(2)}%</span> of total portfolio
                  </span>
                  <span className="money">−{money.format(stress?.lossInr ?? 0)} at −15%</span>
                </div>
              </li>
            );
          })}
        </ul>

        <div className="mt-5 space-y-2 border-t border-white/10 pt-4">
          {risk.stress15Pct.topSectors.map((s) => (
            <p key={s.sector} className="text-[11px] leading-relaxed text-slate-400">
              {s.sentence}
            </p>
          ))}
          <p className="pt-1 text-[11px] leading-relaxed text-slate-500">{risk.denominators.note}</p>
        </div>

        {risk.flags.length > 0 && (
          <ul className="mt-4 space-y-2 border-t border-white/10 pt-4">
            {risk.flags.map((f) => (
              <li key={f.code} className="flex gap-2 text-[11px] leading-relaxed text-slate-400">
                <span
                  className={`mt-0.5 h-fit shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                    f.severity === "high"
                      ? "bg-rose-400/10 text-rose-300"
                      : f.severity === "watch"
                        ? "bg-amber-400/10 text-amber-300"
                        : "bg-white/5 text-slate-400"
                  }`}
                >
                  {f.severity}
                </span>
                <span className="min-w-0 break-words">{f.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* holdings */}
      <section>
        <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Holdings</h2>
          <span className="text-[11px] text-slate-500">
            Tap an indexed stock for its Good News vs. Red Flags brief.
          </span>
        </div>

        <div className="md:overflow-hidden md:rounded-2xl md:border md:border-white/10 md:bg-[#121821]">
          <div className="hidden grid-cols-[1.6fr_repeat(3,1fr)_auto] gap-3 border-b border-white/10 px-4 py-2.5 text-[11px] font-medium uppercase tracking-wide text-slate-500 md:grid">
            <span>Holding</span>
            <span className="text-right">Value</span>
            <span className="text-right">P&amp;L</span>
            <span className="text-right">Weight</span>
            <span className="w-40 text-right">Earnings radar</span>
          </div>

          <ul className="space-y-3 md:space-y-0 md:divide-y md:divide-white/10">
            {holdings.map((h) => (
              <li
                key={h.symbol}
                className="rounded-2xl border border-white/10 bg-[#121821] p-4 md:rounded-none md:border-0 md:p-0"
              >
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-[1.6fr_repeat(3,1fr)_auto] md:items-center md:px-4 md:py-3">
                  <div className="col-span-2 min-w-0 md:col-span-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-slate-100">{h.symbol}</span>
                      {h.isEtf ? (
                        <Badge tone="etf">ETF</Badge>
                      ) : h.indexed ? (
                        <Badge tone="indexed">Indexed</Badge>
                      ) : (
                        <Badge tone="unindexed">Unindexed</Badge>
                      )}
                    </div>
                    <p className="mt-0.5 break-words text-[11px] text-slate-500">
                      {h.sector} · {h.qty} qty · avg <span className="money">{money2.format(h.avgPrice)}</span>
                    </p>
                  </div>

                  <div className="min-w-0 text-xs md:text-right">
                    <span className="block text-[10px] uppercase tracking-wide text-slate-500 md:hidden">
                      Value
                    </span>
                    <span className="money text-slate-300">{money.format(h.currentValue)}</span>
                  </div>

                  <div className={`min-w-0 text-xs md:text-right ${tone(h.pnl)}`}>
                    <span className="block text-[10px] uppercase tracking-wide text-slate-500 md:hidden">
                      P&amp;L
                    </span>
                    <span className="money">{signedMoney(h.pnl)}</span>{" "}
                    <span className="money text-[11px]">({pctFmt(h.pnlPct)})</span>
                  </div>

                  <div className="min-w-0 text-xs md:text-right">
                    <span className="block text-[10px] uppercase tracking-wide text-slate-500 md:hidden">
                      Weight
                    </span>
                    <span className="money text-slate-300">{h.weightPct.toFixed(2)}%</span>
                  </div>

                  <div className="col-span-2 mt-1 md:col-span-1 md:mt-0 md:w-40 md:text-right">
                    {h.isEtf ? (
                      <span className="text-[11px] text-slate-500">No earnings call</span>
                    ) : h.indexed ? (
                      <button
                        onClick={() => setOpenTicker(openTicker === h.symbol ? null : h.symbol)}
                        aria-expanded={openTicker === h.symbol}
                        className="min-h-10 w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300 md:w-auto"
                      >
                        {openTicker === h.symbol ? "Hide brief" : "Good news vs. red flags"}
                      </button>
                    ) : (
                      <span className="text-[11px] text-amber-300/80">Not in index — no brief</span>
                    )}
                  </div>
                </div>

                {openTicker === h.symbol && (
                  <BriefPanel key={h.symbol} ticker={h.symbol} onClose={() => setOpenTicker(null)} />
                )}
              </li>
            ))}
          </ul>
        </div>

        {meta.warnings.length > 0 && (
          <ul className="mt-3 space-y-1 text-[11px] leading-relaxed text-amber-300/90">
            {meta.warnings.map((w) => (
              <li key={w} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Kpi({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl border border-white/10 bg-[#121821] p-4">
      <p className="break-words text-[10px] font-medium uppercase tracking-wide text-slate-500 sm:text-[11px]">
        {label}
      </p>
      <div className="mt-2 min-w-0">{children}</div>
    </div>
  );
}

function Badge({ tone: badgeTone, children }: { tone: "indexed" | "etf" | "unindexed"; children: React.ReactNode }) {
  const cls =
    badgeTone === "indexed"
      ? "bg-emerald-400/10 text-emerald-300"
      : badgeTone === "etf"
        ? "bg-sky-400/10 text-sky-300"
        : "bg-amber-400/10 text-amber-300";
  return (
    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${cls}`}>
      {children}
    </span>
  );
}

/* ----------------------------------------------------------- brief panel */

function BriefPanel({ ticker, onClose }: { ticker: string; onClose: () => void }) {
  const [brief, setBrief] = useState<StockBrief | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<"db" | "generic">("generic");
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  const [question, setQuestion] = useState("");
  const [ask, setAsk] = useState<AskResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askErrorKind, setAskErrorKind] = useState<"db" | "generic">("generic");
  const [activePage, setActivePage] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setBrief(null);
    (async () => {
      try {
        const res = await fetch("/api/stock-brief", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ticker }),
        });
        const json = (await res.json()) as StockBrief & ApiError;
        if (cancelled) return;
        if (!res.ok) {
          setErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
          throw new Error(
            json.message ??
              (isDatabaseFailure(res, json)
                ? "The transcript database is unavailable. Retry in a moment."
                : json.error ?? "Brief unavailable."),
          );
        }
        setBrief(json);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Brief unavailable.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ticker, reloadKey]);

  async function submitAsk(e?: React.FormEvent) {
    e?.preventDefault();
    if (!question.trim() || asking) return;
    setAsking(true);
    setAskError(null);
    setAsk(null);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticker, question: question.trim() }),
      });
      const json = (await res.json()) as AskResult & ApiError;
      if (!res.ok && json.status !== "refused" && json.status !== "not_indexed") {
        setAskErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
        throw new Error(
          json.message ??
            (isDatabaseFailure(res, json)
              ? "The transcript database is unavailable. Retry in a moment."
              : json.error ?? "The question could not be answered."),
        );
      }
      setAsk(json);
      setActivePage(null);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "The question could not be answered.");
    } finally {
      setAsking(false);
    }
  }

  const provider = brief ? (brief.provider ?? brief.growth.provider ?? brief.risk.provider) : null;
  const latency = brief ? brief.latencyMs : null;

  return (
    <div className="mt-3 border-t border-white/10 px-0 pt-4 md:mt-0 md:bg-[#0F1520]/60 md:px-4 md:py-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-100">
            {brief ? brief.document.company : ticker}
            {brief && <span className="ml-2 font-normal text-slate-500">{brief.document.quarter}</span>}
          </p>
          {brief && (
            <a
              href={brief.document.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-0.5 block break-words text-[11px] text-emerald-400 underline-offset-2 hover:underline"
            >
              Source: {brief.document.title} · {brief.document.pages} pages
            </a>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {provider && (
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-1 text-[10px] text-slate-400">
              {provider} · <span className="money">{latency}</span> ms
            </span>
          )}
          <button
            onClick={onClose}
            className="min-h-9 rounded-lg px-2 text-xs text-slate-400 transition hover:text-slate-100"
          >
            Close
          </button>
        </div>
      </div>

      {loading && <BriefSkeleton />}

      {error && (
        <div
          role="alert"
          className={`rounded-xl border px-3 py-3 text-sm ${
            errorKind === "db"
              ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
              : "border-rose-400/30 bg-rose-400/10 text-rose-200"
          }`}
        >
          <p className="font-medium">{errorKind === "db" ? "Database unavailable" : "Brief unavailable"}</p>
          <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{error}</p>
          <button
            onClick={() => setReloadKey((k) => k + 1)}
            className="mt-3 min-h-9 rounded-lg border border-current/30 bg-white/5 px-3 py-1.5 text-xs font-semibold transition hover:bg-white/10"
          >
            Retry brief
          </button>
        </div>
      )}

      {brief && (
        <>
          <div className="grid gap-3 lg:grid-cols-2">
            <Column
              title="Good news"
              tone="good"
              run={brief.growth}
              empty="No concrete positive development passed verification."
            />
            <Column
              title="Red flags"
              tone="bad"
              run={brief.risk}
              empty="No concrete pressure or risk passed verification."
            />
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
            <span className="money">{brief.totals.verified}</span> quote
            {brief.totals.verified === 1 ? "" : "s"} verified character-for-character ·{" "}
            <span className="money">{brief.totals.dropped}</span> rejected by the verifier ·{" "}
            <span className="money">{brief.totals.pageMismatches}</span> page mismatch
            {brief.totals.pageMismatches === 1 ? "" : "es"} corrected. No quote, no bullet.
          </p>

          {/* ask box */}
          <div className="mt-5 rounded-xl border border-white/10 bg-[#0B0F14] p-4">
            <p className="text-xs font-semibold text-slate-200">Ask this transcript</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
              Factual questions only. Every answer must carry a verbatim quote; otherwise it is withheld.
            </p>
            <form onSubmit={submitAsk} className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={500}
                placeholder="e.g. What did management say about demand?"
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2 text-sm text-slate-200 outline-none transition focus:border-emerald-400/60"
              />
              <button
                type="submit"
                disabled={asking || question.trim().length < 3}
                className="min-h-11 rounded-xl bg-emerald-400 px-5 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-40"
              >
                {asking ? "Checking…" : "Ask"}
              </button>
            </form>

            {asking && (
              <div className="mt-3 space-y-2" aria-label="Loading answer">
                <div className="h-3 w-11/12 animate-pulse rounded bg-white/5" />
                <div className="h-3 w-9/12 animate-pulse rounded bg-white/5" />
              </div>
            )}

            {askError && !asking && (
              <div
                role="alert"
                className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
                  askErrorKind === "db"
                    ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                    : "border-rose-400/30 bg-rose-400/10 text-rose-200"
                }`}
              >
                <p className="font-medium">
                  {askErrorKind === "db" ? "Database unavailable" : "Answer withheld"}
                </p>
                <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{askError}</p>
                {askErrorKind === "db" && (
                  <button
                    onClick={() => void submitAsk()}
                    className="mt-3 min-h-9 rounded-lg border border-current/30 bg-white/5 px-3 py-1.5 text-xs font-semibold transition hover:bg-white/10"
                  >
                    Retry question
                  </button>
                )}
              </div>
            )}

            {ask && !asking && (
              <div
                className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
                  ask.status === "refused"
                    ? "border-amber-400/30 bg-amber-400/10 text-amber-100"
                    : ask.status === "insufficient" || ask.status === "not_indexed" || ask.status === "error"
                      ? "border-white/10 bg-white/5 text-slate-300"
                      : "border-emerald-400/25 bg-emerald-400/[0.07] text-slate-100"
                }`}
              >
                {ask.status === "refused" && (
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                    SEBI guardrail · refused
                  </p>
                )}
                {ask.status === "insufficient" && (
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Withheld · no verified quote
                  </p>
                )}
                <p className="break-words leading-relaxed">
                  <AnswerWithPagePills text={ask.answer} onPage={setActivePage} />
                </p>

                {ask.citations.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {ask.citations.map((c, i) => (
                      <details
                        key={`${c.pageNumber}-${i}-${activePage === c.pageNumber ? "open" : "closed"}`}
                        open={activePage === c.pageNumber}
                        className="rounded-lg border border-white/10 bg-[#0B0F14] px-3 py-2 text-xs"
                      >
                        <summary className="flex cursor-pointer items-center justify-between gap-2 text-slate-300">
                          <span className="text-emerald-400">[Page {c.pageNumber}] quote</span>
                          <span className="text-[10px] text-slate-500">
                            {c.pageMatched ? "page verified" : `corrected from page ${c.claimedPageNumber}`}
                          </span>
                        </summary>
                        <blockquote className="mt-2 break-words border-l-2 border-emerald-400/40 pl-3 text-[11px] italic leading-relaxed text-slate-400">
                          “{c.quote}”
                        </blockquote>
                      </details>
                    ))}
                  </div>
                )}

                {(ask.provider || ask.latencyMs) && (
                  <p className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                    {ask.provider && (
                      <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5">
                        {ask.provider}
                      </span>
                    )}
                    {ask.latencyMs !== undefined && <span className="money">{ask.latencyMs} ms</span>}
                  </p>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function AnswerWithPagePills({ text, onPage }: { text: string; onPage: (page: number) => void }) {
  const parts = text.split(/(\[Page\s+\d+\])/gi);
  return (
    <>
      {parts.map((part, i) => {
        const match = part.match(/^\[Page\s+(\d+)\]$/i);
        if (!match) return <span key={i}>{part}</span>;
        const page = Number(match[1]);
        return (
          <button
            key={i}
            type="button"
            onClick={() => onPage(page)}
            className="mx-0.5 inline-flex items-center rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 align-baseline text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-400/20"
          >
            [Page {page}]
          </button>
        );
      })}
    </>
  );
}

function BriefSkeleton() {
  return (
    <div className="grid gap-3 lg:grid-cols-2" aria-label="Loading brief">
      {[0, 1].map((col) => (
        <div key={col} className="rounded-xl border border-white/10 bg-[#0B0F14] p-4">
          <div className="flex items-center justify-between">
            <div className="h-3 w-24 animate-pulse rounded bg-white/5" />
            <div className="h-3 w-10 animate-pulse rounded bg-white/5" />
          </div>
          <div className="mt-4 space-y-3">
            {[0, 1, 2].map((row) => (
              <div key={row} className="rounded-lg bg-white/[0.03] px-3 py-2.5">
                <div className="h-3 w-2/3 animate-pulse rounded bg-white/5" />
                <div className="mt-2 h-3 w-full animate-pulse rounded bg-white/5" />
                <div className="mt-1.5 h-3 w-5/6 animate-pulse rounded bg-white/5" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Column({
  title,
  tone: columnTone,
  run,
  empty,
}: {
  title: string;
  tone: "good" | "bad";
  run: AgentRun;
  empty: string;
}) {
  const dot = columnTone === "good" ? "bg-emerald-400" : "bg-rose-400";
  const titleCls = columnTone === "good" ? "text-emerald-400" : "text-rose-400";
  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className={`flex items-center gap-2 text-xs font-semibold ${titleCls}`}>
          <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} /> {title}
        </p>
        <span className="money shrink-0 text-[10px] text-slate-500">{run.bullets.length} passed</span>
      </div>
      {run.bullets.length === 0 ? (
        <p className="text-xs leading-relaxed text-slate-500">
          {run.error === "no_chunks_retrieved" ? "No source passage retrieved." : empty}
        </p>
      ) : (
        <ul className="space-y-2">
          {run.bullets.map((b, i) => (
            <li key={`${b.pageNumber}-${i}`} className="min-w-0 rounded-lg bg-white/[0.03] px-3 py-2">
              <p className="text-xs font-semibold text-slate-200">{b.heading}</p>
              <p className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-400">{b.claim}</p>
              <details className="mt-1 text-[11px]">
                <summary className="cursor-pointer select-none text-emerald-400">
                  [Page {b.pageNumber}] quote
                  {!b.pageMatched && <span className="ml-1 text-amber-300">(page corrected)</span>}
                </summary>
                <blockquote className="mt-1 break-words border-l-2 border-white/10 pl-2 text-[11px] italic leading-relaxed text-slate-500">
                  “{b.quote}”
                </blockquote>
              </details>
            </li>
          ))}
        </ul>
      )}
      {run.dropped.length > 0 && (
        <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
          {run.dropped.length} proposed bullet{run.dropped.length === 1 ? "" : "s"} dropped: quote not found
          verbatim in the source.
        </p>
      )}
    </div>
  );
}
