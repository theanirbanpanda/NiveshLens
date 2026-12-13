"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnKey } from "@/lib/parser";
import { computeTax } from "@/lib/taxEngine";
import type {
  AnalyzeResponse,
  ApiError,
  FlagsResponse,
  PortfolioResult,
  ScanState,
  WorkspaceTab,
} from "@/lib/uiTypes";
import { DeepDive } from "./components/DeepDive";
import { IpoAccountabilityPanel } from "./components/IpoAccountabilityPanel";
import { TaxSurveillancePanel } from "./components/TaxSurveillancePanel";
import { IdentityBar } from "./components/workspace/IdentityBar";
import { KpiStrip } from "./components/workspace/KpiStrip";
import { OverviewTab } from "./components/workspace/OverviewTab";
import { RisksTab } from "./components/workspace/RisksTab";
import { AskPanel } from "./components/workspace/AskPanel";
import { useDiagnostics } from "./components/workspace/useDiagnostics";
import { usePortfolioPresence } from "./components/PortfolioPresence";
import { isDatabaseFailure } from "./components/format";

/* ------------------------------------------------------------------- page */

export default function HomePage() {
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<"db" | "generic">("generic");
  const [dragging, setDragging] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [openTicker, setOpenTicker] = useState<string | null>(null);
  const [newlyIndexed, setNewlyIndexed] = useState<Set<string>>(new Set());
  const [scan, setScan] = useState<Record<string, ScanState>>({});
  const [tab, setTab] = useState<WorkspaceTab>("overview");
  const [flags, setFlags] = useState<FlagsResponse | null>(null);
  const [flagsLoading, setFlagsLoading] = useState(false);
  const [question, setQuestion] = useState("");
  const [portfolioAsk, setPortfolioAsk] = useState<PortfolioResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askErrorKind, setAskErrorKind] = useState<"db" | "generic">("generic");
  const inputRef = useRef<HTMLInputElement>(null);
  const scanningRef = useRef<Set<string>>(new Set());

  const analyze = useCallback(
    async (
      file: File,
      opts: {
        source: "sample" | "upload";
        controls?: { sheet?: string; mapping?: Partial<Record<ColumnKey, string>> };
      },
    ) => {
      setBusy(true);
      setError(null);
      setPortfolioAsk(null);
      setAskError(null);
      setLastFile(file);
      try {
        const form = new FormData();
        form.append("file", file);
        form.append("source", opts.source);
        if (opts.controls?.sheet) form.append("sheet", opts.controls.sheet);
        if (opts.controls?.mapping) form.append("mapping", JSON.stringify(opts.controls.mapping));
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
        setNewlyIndexed(new Set());
        setScan({});
        setFlags(null);
        setTab("overview");
      } catch (err) {
        setData(null);
        setError(err instanceof Error ? err.message : "Could not analyse this file.");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  /**
   * The bundled sample is a real Kite export whose Client ID was masked to
   * SAMPLE-KITE before it was committed. It goes through the exact same
   * /api/analyze-portfolio pipeline as an upload, tagged source=sample.
   */
  async function loadSample() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/sample-zerodha.xlsx");
      if (!res.ok) throw new Error("The bundled sample file could not be loaded.");
      const blob = await res.blob();
      await analyze(new File([blob], "sample-zerodha.xlsx"), { source: "sample" });
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : "The bundled sample file could not be loaded.");
      setErrorKind("generic");
    }
  }

  async function loadPortfolioFlags(payload: AnalyzeResponse) {
    setFlagsLoading(true);
    try {
      const res = await fetch("/api/portfolio-flags", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          holdings: payload.holdings.map((h) => ({
            symbol: h.symbol,
            sector: h.sector,
            currentValue: h.currentValue,
            weightPct: h.weightPct,
            isEtf: h.isEtf,
          })),
        }),
      });
      const json = (await res.json()) as FlagsResponse & ApiError;
      setFlags(res.ok ? json : null);
    } catch {
      setFlags(null);
    } finally {
      setFlagsLoading(false);
    }
  }

  // Only fetch the cross-holding themes once a workspace exists. Nothing scans
  // in the background: index-stock runs when the user clicks Scan.
  useEffect(() => {
    if (!data) return;
    void loadPortfolioFlags(data);
  }, [data, newlyIndexed]);

  useEffect(() => {
    const handler = () => setOpenTicker(null);
    window.addEventListener("nivesh:save-report", handler);
    return () => window.removeEventListener("nivesh:save-report", handler);
  }, []);

  const scanTicker = useCallback(async (symbol: string) => {
    if (scanningRef.current.has(symbol)) return;
    scanningRef.current.add(symbol);
    setScan((prev) => ({ ...prev, [symbol]: "scanning" }));
    try {
      const res = await fetch("/api/index-stock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticker: symbol }),
      });
      const json = (await res.json()) as { status?: string; brief?: unknown };
      if (res.ok && (json.status === "indexed" || json.status === "cached")) {
        setScan((prev) => ({ ...prev, [symbol]: "indexed" }));
        if (json.brief) setNewlyIndexed((prev) => new Set(prev).add(symbol));
      } else if (res.ok && json.status === "no_filing_available") {
        setScan((prev) => ({ ...prev, [symbol]: "no_filing" }));
      } else {
        setScan((prev) => ({ ...prev, [symbol]: "failed" }));
      }
    } catch {
      setScan((prev) => ({ ...prev, [symbol]: "failed" }));
    } finally {
      scanningRef.current.delete(symbol);
    }
  }, []);

  const diagnostics = useDiagnostics(data?.holdings ?? []);
  const { setHasPortfolio } = usePortfolioPresence();

  // Publish workspace presence so the header can show MCP / eval / print
  // actions only while a portfolio (sample or uploaded) is on screen.
  useEffect(() => {
    setHasPortfolio(Boolean(data));
    return () => setHasPortfolio(false);
  }, [data, setHasPortfolio]);

  const tax = useMemo(() => {
    if (!data) return null;
    return computeTax(
      data.holdings.map((h) => ({
        symbol: h.symbol,
        isin: h.isin,
        sector: h.sector,
        isEtf: h.isEtf,
        qty: h.qty,
        qtyLongTerm: h.qtyLongTerm ?? null,
        investedValue: h.investedValue,
        currentValue: h.currentValue,
        pnl: h.pnl,
        ltp: h.ltp,
      })),
    );
  }, [data]);

  async function askPortfolio(qRaw: string) {
    const q = qRaw.trim();
    if (!data || q.length < 3 || asking) return;
    setAsking(true);
    setAskError(null);
    setPortfolioAsk(null);
    try {
      const res = await fetch("/api/ask-portfolio", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          question: q,
          holdings: data.holdings.map((h) => ({
            symbol: h.symbol,
            sector: h.sector,
            currentValue: h.currentValue,
            weightPct: h.weightPct,
            isEtf: h.isEtf,
            pnl: h.pnl,
            investedValue: h.investedValue,
          })),
        }),
      });
      const json = (await res.json()) as PortfolioResult & ApiError;
      if (!res.ok && json.status !== "refused" && json.status !== "insufficient") {
        setAskErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
        throw new Error(
          json.message ??
            (isDatabaseFailure(res, json)
              ? "The brief cache is unavailable. Retry in a moment."
              : json.error ?? "The question could not be answered."),
        );
      }
      setPortfolioAsk(json);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "The question could not be answered.");
    } finally {
      setAsking(false);
    }
  }

  function submitPortfolioQuestion(e?: React.FormEvent) {
    e?.preventDefault();
    void askPortfolio(question);
  }

  function askChip(chip: string) {
    setQuestion(chip);
    void askPortfolio(chip);
  }

  function clearData() {
    setData(null);
    setPendingFile(null);
    setLastFile(null);
    setError(null);
    setOpenTicker(null);
    setNewlyIndexed(new Set());
    setScan({});
    setFlags(null);
    setQuestion("");
    setPortfolioAsk(null);
    setTab("overview");
    scanningRef.current = new Set();
  }

  const scanning = Object.values(scan).some((s) => s === "queued" || s === "scanning");

  const equity = data?.holdings.filter((h) => !h.isEtf) ?? [];
  const indexedCount = equity.filter((h) => h.indexed || newlyIndexed.has(h.symbol) || scan[h.symbol] === "indexed").length;
  const missing = equity
    .filter((h) => !h.indexed && !newlyIndexed.has(h.symbol) && scan[h.symbol] !== "indexed")
    .map((h) => h.symbol);

  const tabs: Array<{ id: WorkspaceTab; label: string; count: number }> = [
    { id: "overview", label: "Overview & Holdings", count: data?.holdings.length ?? 0 },
    { id: "risks", label: "Hidden Risks & Shocks", count: flags?.themes.length ?? 0 },
    { id: "ipo", label: "IPO & Management", count: diagnostics.ipo?.overhang.events.length ?? 0 },
    {
      id: "tax",
      label: "Tax, Surveillance & Ask AI",
      count: tax ? tax.harvestRows.length : (data?.risk.surveillance?.rows.length ?? 0),
    },
  ];

  return (
    <div className="pt-6 sm:pt-10">
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.csv"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void analyze(file, { source: "upload" });
          e.target.value = "";
        }}
      />

      {!data && (
        <>
          <section className="mx-auto max-w-3xl text-center">
            <p className="mb-3 text-[11px] font-medium uppercase tracking-[0.2em] text-emerald-400">
              Portfolio health checkup · Quote-verified earnings radar
            </p>
            <h1 className="text-balance text-3xl font-semibold tracking-tight text-slate-100 sm:text-5xl">
              Own your stocks with open eyes.
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-pretty text-sm leading-relaxed text-slate-400 sm:text-base">
              AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors—zero stock
              tips, zero guesswork.
            </p>
          </section>

          <section className="mx-auto mt-7 max-w-xl sm:mt-9">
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
                if (file) void analyze(file, { source: "upload" });
              }}
              className={`no-print rounded-2xl border border-dashed bg-[#121821] px-4 py-6 text-center transition sm:px-6 ${
                dragging ? "border-emerald-400/60 bg-emerald-400/5" : "border-white/10"
              }`}
            >
              <p className="text-sm font-medium text-slate-200">Drop a holdings file here</p>
              <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-slate-500">
                Zerodha .xlsx works immediately. Other broker exports get a one-tap column confirmation before the
                maths runs. Filings are discovered and parsed automatically—you never upload a PDF.
              </p>
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-center">
                <button
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                  className="min-h-11 rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-white/20 hover:bg-white/10 disabled:opacity-50"
                >
                  {busy ? "Reading…" : "Upload Holdings (.xlsx / .csv)"}
                </button>
                <button
                  onClick={() => void loadSample()}
                  disabled={busy}
                  className="min-h-11 rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300 disabled:opacity-50"
                >
                  {busy ? "Loading…" : "Load Sample Portfolio"}
                </button>
              </div>
              <p className="mt-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[10px] text-slate-500">
                <span>In-memory only</span>
                <span aria-hidden>·</span>
                <span>Zero holdings stored</span>
                <span aria-hidden>·</span>
                <span>Official exchange data</span>
              </p>
            </div>
          </section>
        </>
      )}

      {error && (
        <div
          role="alert"
          className={`mx-auto mt-4 max-w-3xl rounded-2xl border px-4 py-3 text-sm ${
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
                onClick={() =>
                  void analyze(lastFile, {
                    source: data?.meta.source ?? "upload",
                  })
                }
                disabled={busy}
                className="min-h-10 shrink-0 rounded-xl border border-amber-300/40 bg-amber-300/10 px-4 py-2 text-xs font-semibold text-amber-100 transition hover:bg-amber-300/20 disabled:opacity-50"
              >
                Retry
              </button>
            )}
          </div>
        </div>
      )}

      {data && (
        <div className="space-y-3">
          <IdentityBar
            meta={data.meta}
            reconciliation={data.risk.reconciliation}
            coverage={{ indexed: indexedCount, total: equity.length }}
            missing={missing}
            scanning={scanning}
            busy={busy}
            onUpload={() => inputRef.current?.click()}
            onLoadSample={() => void loadSample()}
            onClear={clearData}
            onScanMissing={() => {
              void (async () => {
                for (const ticker of missing) await scanTicker(ticker);
              })();
            }}
          />

          {data.meta.autoMapped && pendingFile ? (
            <ConfirmColumns
              key={`${data.meta.sheetName}:${data.meta.mappingSource}`}
              data={data}
              busy={busy}
              onConfirm={(mapping) =>
                void analyze(pendingFile, {
                  source: data.meta.source ?? "upload",
                  controls: { sheet: data.meta.sheetName, mapping },
                })
              }
              onDismiss={() => setData({ ...data, meta: { ...data.meta, autoMapped: false } })}
            />
          ) : (
            tax && (
              <>
                <KpiStrip
                  risk={data.risk}
                  tax={tax}
                  ipoOverhang={diagnostics.ipo?.overhang ?? null}
                  ipoLoading={diagnostics.loading}
                />

                <div className="no-print -mx-1 overflow-x-auto px-1 pb-1">
                  <div
                    role="tablist"
                    aria-label="Workspace sections"
                    className="flex w-max min-w-full gap-1 rounded-xl border border-white/10 bg-[#121821] p-1"
                  >
                    {tabs.map((t) => (
                      <button
                        key={t.id}
                        role="tab"
                        aria-selected={tab === t.id}
                        onClick={() => setTab(t.id)}
                        className={`flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition sm:text-xs ${
                          tab === t.id
                            ? "bg-emerald-400 text-slate-950"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {t.label}
                        <span
                          className={`money rounded-full px-1.5 py-0.5 text-[10px] ${
                            tab === t.id ? "bg-slate-950/15 text-slate-900" : "bg-white/5 text-slate-500"
                          }`}
                        >
                          {t.count}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Every panel stays mounted so the printed report contains the
                    whole workspace, not just the tab that happens to be open. */}
                <div role="tabpanel" aria-label={tabs.find((t) => t.id === tab)?.label} className="space-y-3">
                  <div className={tab === "overview" ? undefined : "tab-offscreen"}>
                    <OverviewTab
                      data={data}
                      scan={scan}
                      newlyIndexed={newlyIndexed}
                      scanning={scanning}
                      onScan={(ticker) => void scanTicker(ticker)}
                      onOpen={setOpenTicker}
                    />
                  </div>

                  <div className={tab === "risks" ? undefined : "tab-offscreen"}>
                    <RisksTab
                      contagion={diagnostics.contagion}
                      loading={diagnostics.loading}
                      error={diagnostics.error}
                      flags={flags}
                      flagsLoading={flagsLoading}
                      promoterRadar={data.risk.promoterRadar}
                      onOpen={setOpenTicker}
                    />
                  </div>

                  <div className={tab === "ipo" ? undefined : "tab-offscreen"}>
                    <section className="rounded-2xl border border-white/10 bg-[#121821] p-3.5 sm:p-4">
                      <div className="flex flex-wrap items-baseline justify-between gap-1">
                        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                          IPO lock-in, Reg-32 proceeds and management promises
                        </h2>
                        <span className="text-[10px] text-slate-500">
                          {diagnostics.loading ? "Loading records…" : "Seeded from official filings"}
                        </span>
                      </div>
                      {diagnostics.error && (
                        <p className="mt-2 break-words rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                          {diagnostics.error}
                        </p>
                      )}
                      <div className="mt-2">
                        <IpoAccountabilityPanel
                          data={diagnostics.ipo}
                          ledger={diagnostics.ledger}
                          loading={diagnostics.loading}
                        />
                      </div>
                    </section>
                  </div>

                  <div className={tab === "tax" ? undefined : "tab-offscreen"}>
                    <div className="space-y-4">
                      <section className="rounded-2xl border border-white/10 bg-[#121821] p-3.5 sm:p-4">
                        <div className="flex flex-wrap items-baseline justify-between gap-1">
                          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                            FY26–27 tax-loss harvesting &amp; exchange surveillance
                          </h2>
                          <span className="text-[10px] text-slate-500">Estimate, not advice</span>
                        </div>
                        <div className="mt-2">
                          <TaxSurveillancePanel tax={tax} surveillance={data.risk.surveillance} />
                        </div>
                      </section>

                      <AskPanel
                        question={question}
                        setQuestion={setQuestion}
                        asking={asking}
                        result={portfolioAsk}
                        error={askError}
                        errorKind={askErrorKind}
                        onSubmit={submitPortfolioQuestion}
                        onChip={askChip}
                        onOpen={setOpenTicker}
                      />
                    </div>
                  </div>
                </div>

                <p className="px-1 pb-2 text-[10px] leading-relaxed text-slate-500">
                  <span className="font-medium text-slate-400">Reported</span> = verbatim quote from a source
                  filing · <span className="font-medium text-slate-400">Deterministic</span> = rupee/% math
                  computed in code · <span className="font-medium text-slate-400">AI</span> = cited synthesis
                  over retrieved excerpts only.
                </p>
              </>
            )
          )}
        </div>
      )}

      {openTicker && <DeepDive ticker={openTicker} onClose={() => setOpenTicker(null)} />}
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
    <section className="mx-auto mt-1 max-w-3xl rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-4 sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-amber-300">Confirm columns to see the risk report</p>
          <p className="mt-1 break-words text-xs leading-relaxed text-slate-400">
            Read <span className="money">{data.meta.rowCount}</span> holdings from “{data.meta.sheetName}”. This
            is not a Zerodha export, so columns were auto-mapped — check them before trusting the numbers.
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
