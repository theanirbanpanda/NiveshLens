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
  status: "refused" | "answered" | "insufficient" | "not_indexed";
  answer: string;
  citations: Citation[];
  detail?: string;
  provider?: string;
  latencyMs?: number;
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

const SECTOR_COLORS = [
  "#0f766e",
  "#0e7490",
  "#4f46e5",
  "#7c3aed",
  "#be185d",
  "#b45309",
  "#4d7c0f",
  "#0369a1",
  "#9f1239",
  "#374151",
];

/* ------------------------------------------------------------------- page */

export default function HomePage() {
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [openTicker, setOpenTicker] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function analyze(
    file: File,
    controls?: { sheet?: string; mapping?: Partial<Record<ColumnKey, string>> },
  ) {
    setBusy(true);
    setError(null);
    setOpenTicker(null);
    try {
      const form = new FormData();
      form.append("file", file);
      if (controls?.sheet) form.append("sheet", controls.sheet);
      if (controls?.mapping) form.append("mapping", JSON.stringify(controls.mapping));
      const res = await fetch("/api/analyze-portfolio", { method: "POST", body: form });
      const json = (await res.json()) as AnalyzeResponse & { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not analyse this file.");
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
    }
  }

  return (
    <div className="pt-12">
      {/* hero */}
      <section className="mx-auto max-w-3xl text-center">
        <p className="mb-3 text-xs font-medium uppercase tracking-[0.18em] text-[var(--accent)]">
          Portfolio risk checkup · Earnings radar
        </p>
        <h1 className="text-balance text-4xl font-semibold tracking-tight sm:text-5xl">
          Own your stocks with open eyes.
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-pretty text-base leading-relaxed text-[var(--muted)]">
          AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors—zero stock
          tips, zero guesswork.
        </p>
      </section>

      {/* upload */}
      <section className="mx-auto mt-10 max-w-2xl">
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
          className={`rounded-2xl border-2 border-dashed bg-[var(--card)] px-6 py-9 text-center transition ${
            dragging ? "border-[var(--accent)] bg-[var(--accent-soft)]/40" : "border-[var(--line)]"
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
          <p className="text-sm font-medium">Drop a holdings .xlsx or .csv here</p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            Zerodha exports work immediately. Any other broker file is auto-mapped, and you get a one-click
            column confirmation before the maths runs. Files are parsed in memory and never stored.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={() => inputRef.current?.click()}
              disabled={busy}
              className="rounded-xl bg-[var(--ink)] px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
            >
              {busy ? "Reading…" : "Choose file"}
            </button>
            <button
              onClick={() => void loadSample()}
              disabled={busy}
              className="rounded-xl border border-[var(--line)] bg-white px-4 py-2 text-sm font-medium transition hover:border-slate-400 disabled:opacity-50"
            >
              Load Sample Portfolio
            </button>
          </div>
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-xl bg-[var(--loss-soft)] px-4 py-3 text-sm text-[var(--loss)]">
            {error}
          </p>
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

      {data && <Report data={data} openTicker={openTicker} setOpenTicker={setOpenTicker} />}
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
    <section className="mx-auto mt-6 max-w-3xl rounded-2xl border border-[var(--warn)]/30 bg-[var(--warn-soft)]/50 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">Confirm columns</p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            This file is not a Zerodha export. Columns were auto-mapped from “{data.meta.sheetName}” — check them
            before trusting the numbers.{" "}
            {data.meta.mappingSource === "model"
              ? "Only the header row and value shapes (no cell contents) were sent to the model to infer the mapping."
              : "Nothing is sent to a model; this preview stays in your browser."}
          </p>
        </div>
        <button
          onClick={onDismiss}
          className="rounded-lg border border-[var(--line)] bg-white px-3 py-1.5 text-xs font-medium transition hover:border-slate-400"
        >
          Looks right
        </button>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {CONFIRM_FIELDS.map((field) => (
          <label key={field.key} className="block text-[11px] font-medium text-[var(--muted)]">
            {field.label}
            {field.required ? <span className="text-[var(--loss)]"> *</span> : null}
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
              className="mt-1 w-full rounded-lg border border-[var(--line)] bg-white px-2 py-1.5 text-xs text-[var(--ink)]"
            >
              <option value="">— not in this file —</option>
              {headers.map((h) => (
                <option key={h} value={h}>
                  {h}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          onClick={() => onConfirm(mapping)}
          disabled={!canConfirm}
          className="rounded-xl bg-[var(--ink)] px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
        >
          {busy ? "Recomputing…" : "Confirm Columns"}
        </button>
        <span className="text-[11px] text-[var(--muted)]">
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
  const pnlTone = risk.totals.pnl >= 0 ? "text-[var(--accent)]" : "text-[var(--loss)]";

  return (
    <div className="mt-12 space-y-10">
      {/* file provenance */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--muted)]">
        <span>
          Parsed <strong className="text-[var(--ink)]">“{meta.sheetName}”</strong> sheet · {meta.rowCount} holdings
          · {meta.mappingSource === "zerodha" ? "Zerodha export" : `${meta.format.toUpperCase()} · ${meta.mappingSource} mapping`}
        </span>
        <span
          className={`rounded-full px-2.5 py-1 ${
            risk.reconciliation.ok === false
              ? "bg-[var(--warn-soft)] text-[var(--warn)]"
              : risk.reconciliation.ok === true
                ? "bg-emerald-50 text-emerald-700"
                : "bg-slate-100 text-slate-600"
          }`}
        >
          {risk.reconciliation.ok === false
            ? "Totals differ from the file summary"
            : risk.reconciliation.ok === true
              ? "Reconciled with the file summary"
              : "No file summary to reconcile"}
        </span>
      </div>

      {/* metric cards */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card label="Total value">
          <p className="text-2xl font-semibold tracking-tight tnum">{money.format(risk.totals.currentValue)}</p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            {risk.totals.holdingsCount} holdings · {money.format(risk.totals.invested)} invested
          </p>
        </Card>

        <Card label="Overall P&L">
          <p className={`text-2xl font-semibold tracking-tight tnum ${pnlTone}`}>
            {signedMoney(risk.totals.pnl)}
          </p>
          <p className={`mt-1 text-xs font-medium tnum ${pnlTone}`}>{pctFmt(risk.totals.pnlPct)} on cost</p>
        </Card>

        <Card label="Largest sector">
          <p className="text-2xl font-semibold tracking-tight tnum">
            {risk.concentration.topSectorWeightPct.toFixed(1)}%
          </p>
          <p className="mt-1 truncate text-xs text-[var(--muted)]" title={risk.concentration.topSector}>
            {risk.concentration.topSector} · {risk.concentration.band} · of equity
          </p>
          <p className="mt-1 text-[11px] text-[var(--muted)]">
            {risk.concentration.topSectorWeightOfPortfolioPct.toFixed(1)}% of total portfolio · top 2 stocks{" "}
            {risk.concentration.top2StockConcentrationPct.toFixed(1)}%
          </p>
        </Card>

        <Card label={`Stress test: ${risk.stress15Pct.worstSector} −15%`}>
          <p className="text-2xl font-semibold tracking-tight tnum text-[var(--loss)]">
            −{money.format(risk.stress15Pct.lossInr)}
          </p>
          <p className="mt-1 text-xs text-[var(--muted)]">
            {risk.stress15Pct.lossPctOfPortfolio.toFixed(2)}% of <strong>total</strong> portfolio value (ETFs
            included) · all equity sectors −15% would be −{money.format(risk.stress15Pct.allSectorsLossInr)}
          </p>
        </Card>
      </section>

      {/* sector concentration */}
      <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">Sector concentration</h2>
          <span className="text-xs text-[var(--muted)]">
            {risk.sectors.length} sectors · HHI {risk.concentration.hhi.toFixed(3)} · ETFs excluded
          </span>
        </div>
        <p className="mt-1 text-[11px] text-[var(--muted)]">
          Sector % is a share of <strong>equity only</strong>. Stress ₹ loss is a share of <strong>total</strong>{" "}
          portfolio value (equity {risk.denominators.equitySharePct.toFixed(1)}% · ETFs{" "}
          {risk.denominators.etfSharePct.toFixed(1)}%).
        </p>

        <div className="mt-4 flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
          {risk.sectors.map((s) => (
            <div
              key={s.sector}
              title={`${s.sector}: ${s.weightOfEquityPct.toFixed(2)}% of equity · ${s.weightOfPortfolioPct.toFixed(
                2,
              )}% of total`}
              style={{ width: `${s.weightOfEquityPct}%`, backgroundColor: colorFor(s.sector) }}
            />
          ))}
        </div>

        <ul className="mt-4 grid gap-x-8 gap-y-2 sm:grid-cols-2">
          {risk.sectors.map((s) => {
            const stress = risk.stress15Pct.perSector.find((p) => p.sector === s.sector);
            return (
              <li key={s.sector} className="flex items-center justify-between gap-3 text-xs">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: colorFor(s.sector) }}
                  />
                  <span className="truncate">{s.sector}</span>
                </span>
                <span className="shrink-0 text-[var(--muted)] tnum">
                  {s.weightOfEquityPct.toFixed(2)}% eq · {s.weightOfPortfolioPct.toFixed(2)}% total · −
                  {money.format(stress?.lossInr ?? 0)} @ −15%
                </span>
              </li>
            );
          })}
        </ul>

        <div className="mt-4 space-y-1 border-t border-[var(--line)] pt-3">
          {risk.stress15Pct.topSectors.map((s) => (
            <p key={s.sector} className="text-xs leading-relaxed text-[var(--muted)]">
              {s.sentence}
            </p>
          ))}
          <p className="pt-1 text-[11px] leading-relaxed text-[var(--muted)]">{risk.denominators.note}</p>
        </div>

        {risk.flags.length > 0 && (
          <ul className="mt-4 space-y-1.5 border-t border-[var(--line)] pt-3">
            {risk.flags.map((f) => (
              <li key={f.code} className="text-xs text-[var(--muted)]">
                <span
                  className={`mr-2 inline-block rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                    f.severity === "high"
                      ? "bg-[var(--loss-soft)] text-[var(--loss)]"
                      : f.severity === "watch"
                        ? "bg-[var(--warn-soft)] text-[var(--warn)]"
                        : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {f.severity}
                </span>
                {f.message}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* holdings */}
      <section>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold">Holdings</h2>
          <span className="text-xs text-[var(--muted)]">
            Click a stock for its citation-backed Good News vs. Red Flags brief.
          </span>
        </div>

        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--card)]">
          <div className="hidden grid-cols-[1.6fr_repeat(3,1fr)_auto] gap-3 border-b border-[var(--line)] px-4 py-2.5 text-[11px] font-medium uppercase tracking-wide text-[var(--muted)] sm:grid">
            <span>Holding</span>
            <span className="text-right">Value</span>
            <span className="text-right">P&amp;L</span>
            <span className="text-right">Weight</span>
            <span className="w-36 text-right">Earnings radar</span>
          </div>

          <ul className="divide-y divide-[var(--line)]">
            {holdings.map((h) => (
              <li key={h.symbol}>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 px-4 py-3 sm:grid-cols-[1.6fr_repeat(3,1fr)_auto] sm:items-center">
                  <div className="col-span-2 min-w-0 sm:col-span-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{h.symbol}</span>
                      {h.isEtf && <Badge tone="slate">ETF</Badge>}
                      {!h.isEtf && !h.indexed && <Badge tone="amber">No transcript indexed</Badge>}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-[var(--muted)]">
                      {h.sector} · {h.qty} qty · avg {money2.format(h.avgPrice)}
                    </p>
                  </div>

                  <div className="text-xs sm:text-right">
                    <span className="text-[var(--muted)] sm:hidden">Value </span>
                    <span className="tnum">{money.format(h.currentValue)}</span>
                  </div>

                  <div className={`text-xs sm:text-right ${h.pnl >= 0 ? "text-[var(--accent)]" : "text-[var(--loss)]"}`}>
                    <span className="text-[var(--muted)] sm:hidden">P&amp;L </span>
                    <span className="tnum">{signedMoney(h.pnl)}</span>{" "}
                    <span className="tnum">({pctFmt(h.pnlPct)})</span>
                  </div>

                  <div className="text-xs sm:text-right">
                    <span className="text-[var(--muted)] sm:hidden">Weight </span>
                    <span className="tnum">{h.weightPct.toFixed(2)}%</span>
                  </div>

                  <div className="col-span-2 mt-1 sm:col-span-1 sm:mt-0 sm:w-36 sm:text-right">
                    {h.isEtf ? (
                      <span className="text-[11px] text-[var(--muted)]">No earnings call</span>
                    ) : h.indexed ? (
                      <button
                        onClick={() => setOpenTicker(openTicker === h.symbol ? null : h.symbol)}
                        className="w-full rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs font-medium transition hover:border-[var(--accent)] hover:text-[var(--accent)] sm:w-auto"
                      >
                        {openTicker === h.symbol ? "Hide brief" : "Good news vs. red flags"}
                      </button>
                    ) : (
                      <span className="text-[11px] text-[var(--muted)]">Not in index — no brief</span>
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
          <ul className="mt-3 space-y-1 text-xs text-[var(--warn)]">
            {meta.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Card({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4">
      <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">{label}</p>
      <div className="mt-2">{children}</div>
    </div>
  );
}

function Badge({ tone, children }: { tone: "slate" | "amber"; children: React.ReactNode }) {
  const cls =
    tone === "amber"
      ? "bg-[var(--warn-soft)] text-[var(--warn)]"
      : "bg-slate-100 text-slate-600";
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${cls}`}>{children}</span>;
}

/* ----------------------------------------------------------- brief panel */

function BriefPanel({ ticker, onClose }: { ticker: string; onClose: () => void }) {
  const [brief, setBrief] = useState<StockBrief | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [question, setQuestion] = useState("");
  const [ask, setAsk] = useState<AskResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/stock-brief", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ticker }),
        });
        const json = (await res.json()) as StockBrief & { message?: string; error?: string };
        if (cancelled) return;
        if (!res.ok) throw new Error(json.message ?? json.error ?? "Brief unavailable.");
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
  }, [ticker]);

  async function submitAsk(e: React.FormEvent) {
    e.preventDefault();
    if (!question.trim() || asking) return;
    setAsking(true);
    setAskError(null);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticker, question: question.trim() }),
      });
      const json = (await res.json()) as AskResult & { message?: string; error?: string };
      if (!res.ok && json.status !== "refused" && json.status !== "not_indexed") {
        throw new Error(json.message ?? json.error ?? "The question could not be answered.");
      }
      setAsk(json);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "The question could not be answered.");
    } finally {
      setAsking(false);
    }
  }

  const provider = brief ? (brief.provider ?? brief.growth.provider ?? brief.risk.provider) : null;
  const latency = brief ? brief.latencyMs : null;

  return (
    <div className="border-t border-[var(--line)] bg-slate-50/70 px-4 py-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">
            {brief ? brief.document.company : ticker}
            {brief && <span className="ml-2 font-normal text-[var(--muted)]">{brief.document.quarter}</span>}
          </p>
          {brief && (
            <a
              href={brief.document.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-[var(--accent)] underline-offset-2 hover:underline"
            >
              Source: {brief.document.title} · {brief.document.pages} pages
            </a>
          )}
        </div>
        <div className="flex items-center gap-2">
          {provider && (
            <span className="rounded-full bg-white px-2 py-1 text-[10px] text-[var(--muted)] ring-1 ring-[var(--line)]">
              {provider} · {latency} ms
            </span>
          )}
          <button onClick={onClose} className="text-xs text-[var(--muted)] hover:text-[var(--ink)]">
            Close
          </button>
        </div>
      </div>

      {loading && <p className="text-sm text-[var(--muted)]">Running Growth and Risk agents over the transcript…</p>}
      {error && <p className="rounded-lg bg-[var(--loss-soft)] px-3 py-2 text-sm text-[var(--loss)]">{error}</p>}

      {brief && (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Column title="Good news" tone="good" run={brief.growth} empty="No concrete positive development passed verification." />
            <Column title="Red flags" tone="bad" run={brief.risk} empty="No concrete pressure or risk passed verification." />
          </div>

          <p className="mt-3 text-[11px] text-[var(--muted)]">
            {brief.totals.verified} quote{brief.totals.verified === 1 ? "" : "s"} verified character-for-character
            against the source · {brief.totals.dropped} rejected by the verifier · {brief.totals.pageMismatches}{" "}
            page mismatch{brief.totals.pageMismatches === 1 ? "" : "es"} corrected. No quote, no bullet.
          </p>

          {/* ask box */}
          <div className="mt-5 rounded-xl border border-[var(--line)] bg-white p-4">
            <p className="text-xs font-semibold">Ask this transcript</p>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">
              Factual questions only. Every answer must carry a verbatim quote; otherwise it is withheld.
            </p>
            <form onSubmit={submitAsk} className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                maxLength={500}
                placeholder="e.g. What did management say about demand?"
                className="min-w-0 flex-1 rounded-lg border border-[var(--line)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={asking || question.trim().length < 3}
                className="rounded-lg bg-[var(--ink)] px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-40"
              >
                {asking ? "Checking…" : "Ask"}
              </button>
            </form>

            {askError && <p className="mt-3 text-sm text-[var(--loss)]">{askError}</p>}

            {ask && (
              <div
                className={`mt-3 rounded-lg px-3 py-3 text-sm ${
                  ask.status === "refused"
                    ? "bg-[var(--warn-soft)] text-[var(--warn)]"
                    : ask.status === "insufficient" || ask.status === "not_indexed"
                      ? "bg-slate-100 text-slate-700"
                      : "bg-[var(--accent-soft)]/50 text-[var(--ink)]"
                }`}
              >
                <p className="leading-relaxed">{ask.answer}</p>
                {ask.citations.map((c, i) => (
                  <details key={`${c.pageNumber}-${i}`} className="mt-2 text-xs">
                    <summary className="cursor-pointer select-none font-medium">
                      [Page {c.pageNumber}]{" "}
                      {c.pageMatched ? "page verified" : `model said page ${c.claimedPageNumber}; corrected`}
                    </summary>
                    <blockquote className="mt-1 border-l-2 border-[var(--accent)] pl-3 italic text-[var(--muted)]">
                      “{c.quote}”
                    </blockquote>
                  </details>
                ))}
                {ask.provider && (
                  <p className="mt-2 text-[10px] text-[var(--muted)]">
                    {ask.provider} · {ask.latencyMs} ms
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

function Column({
  title,
  tone,
  run,
  empty,
}: {
  title: string;
  tone: "good" | "bad";
  run: AgentRun;
  empty: string;
}) {
  const dot = tone === "good" ? "bg-[var(--accent)]" : "bg-[var(--loss)]";
  const titleCls = tone === "good" ? "text-[var(--accent)]" : "text-[var(--loss)]";
  return (
    <div className="rounded-xl border border-[var(--line)] bg-white p-4">
      <div className="mb-2 flex items-center justify-between">
        <p className={`flex items-center gap-2 text-xs font-semibold ${titleCls}`}>
          <span className={`h-2 w-2 rounded-full ${dot}`} /> {title}
        </p>
        <span className="text-[10px] text-[var(--muted)]">{run.bullets.length} passed</span>
      </div>
      {run.bullets.length === 0 ? (
        <p className="text-xs text-[var(--muted)]">{run.error === "no_chunks_retrieved" ? "No source passage retrieved." : empty}</p>
      ) : (
        <ul className="space-y-2">
          {run.bullets.map((b, i) => (
            <li key={`${b.pageNumber}-${i}`} className="rounded-lg bg-slate-50 px-3 py-2">
              <p className="text-xs font-semibold">{b.heading}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-700">{b.claim}</p>
              <details className="mt-1 text-[11px]">
                <summary className="cursor-pointer select-none text-[var(--accent)]">
                  [Page {b.pageNumber}] quote
                  {!b.pageMatched && <span className="ml-1 text-[var(--warn)]">(page corrected)</span>}
                </summary>
                <blockquote className="mt-1 border-l-2 border-[var(--line)] pl-2 italic text-[var(--muted)]">
                  “{b.quote}”
                </blockquote>
              </details>
            </li>
          ))}
        </ul>
      )}
      {run.dropped.length > 0 && (
        <p className="mt-2 text-[10px] text-[var(--muted)]">
          {run.dropped.length} proposed bullet{run.dropped.length === 1 ? "" : "s"} dropped: quote not found
          verbatim in the source.
        </p>
      )}
    </div>
  );
}
