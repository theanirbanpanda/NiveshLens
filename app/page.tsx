"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnKey } from "@/lib/parser";
import { computeTax } from "@/lib/taxEngine";
import type {
  AnalyzeResponse,
  ApiError,
  FlagsResponse,
  PortfolioAnnouncement,
  PortfolioResult,
} from "@/lib/uiTypes";
import { DeepDive } from "./components/DeepDive";
import { TaxSurveillancePanel } from "./components/TaxSurveillancePanel";
import { IdentityBar } from "./components/workspace/IdentityBar";
import { OverviewTab } from "./components/workspace/OverviewTab";
import { PortfolioHealthCard } from "./components/workspace/PortfolioHealthCard";
import { PromiseDeliveryLedger } from "./components/workspace/PromiseDeliveryLedger";
import { RecentIposPanel } from "./components/workspace/RecentIposPanel";
import { AnnouncementsFeed } from "./components/workspace/AnnouncementsFeed";
import { useAnnouncements } from "./components/workspace/useAnnouncements";
import { RisksTab } from "./components/workspace/RisksTab";
import { AskPanel } from "./components/workspace/AskPanel";
import { useDiagnostics } from "./components/workspace/useDiagnostics";
import { usePortfolioPresence } from "./components/PortfolioPresence";
import { useWorkspaceState } from "./components/WorkspaceState";
import { isDatabaseFailure } from "./components/format";

/* ------------------------------------------------ upload transport guards */

// Vercel rejects serverless request bodies over 4.5 MB at the edge, often
// closing the connection while the browser is still streaming. Cap uploads
// below that limit and retry idempotent analysis POSTs on transient network
// failures so a dropped connection never surfaces as raw "Failed to fetch".
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const UPLOAD_LIMIT_LABEL = "4 MB";

function formatMb(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* -------------------------------------------------------- management views */

type ManagementView = "health" | "announcements" | "ipo";

const MANAGEMENT_VIEWS: Array<{ id: ManagementView; label: string }> = [
  { id: "health", label: "Health & Promises" },
  { id: "announcements", label: "Announcements" },
  { id: "ipo", label: "IPO & Reg-32" },
];

/* ------------------------------------------------------------------- page */

export default function HomePage() {
  // Parsed portfolio + scan progress live above the route so "Back to
  // Workspace" (and browser back) returns to the loaded report, not the
  // upload landing page. They are still memory-only and never persisted.
  const { data, setData, tab, setTab, newlyIndexed, setNewlyIndexed, scan, setScan } =
    useWorkspaceState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<"db" | "generic">("generic");
  const [dragging, setDragging] = useState(false);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const [openTicker, setOpenTicker] = useState<string | null>(null);
  const [flags, setFlags] = useState<FlagsResponse | null>(null);
  const [flagsLoading, setFlagsLoading] = useState(false);
  const [managementView, setManagementView] = useState<ManagementView>("health");
  const [announcementViewKey, setAnnouncementViewKey] = useState(0);
  const [question, setQuestion] = useState("");
  const [portfolioAsk, setPortfolioAsk] = useState<PortfolioResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askErrorKind, setAskErrorKind] = useState<"db" | "generic">("generic");
  const [askHistory, setAskHistory] = useState<
    Array<{
      question: string;
      intent?: string;
      entities?: string[];
      answer?: string;
      factsUsed?: string[];
    }>
  >([]);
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
      setError(null);
      setErrorKind("generic");
      if (opts.source === "upload" && file.size > MAX_UPLOAD_BYTES) {
        setData(null);
        setPendingFile(null);
        setLastFile(null);
        setError(
          `This file is ${formatMb(file.size)} MB. Live uploads are limited to ${UPLOAD_LIMIT_LABEL}; export only your current holdings (not order history) and try again.`,
        );
        return;
      }
      setBusy(true);
      setPortfolioAsk(null);
      setAskError(null);
      setLastFile(file);
      try {
        let res: Response | null = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          const form = new FormData();
          form.append("file", file);
          form.append("source", opts.source);
          if (opts.controls?.sheet) form.append("sheet", opts.controls.sheet);
          if (opts.controls?.mapping) form.append("mapping", JSON.stringify(opts.controls.mapping));
          try {
            res = await fetch("/api/analyze-portfolio", { method: "POST", body: form });
            break;
          } catch {
            if (attempt < 2) await wait(700 * (attempt + 1));
          }
        }
        if (!res) {
          throw new Error(
            "The analysis server could not be reached. Check your connection and try again.",
          );
        }
        const raw = await res.text();
        let json: AnalyzeResponse & ApiError;
        try {
          json = JSON.parse(raw) as AnalyzeResponse & ApiError;
        } catch {
          if (res.status === 413) {
            throw new Error(
              `This file is too large for the live upload limit (${UPLOAD_LIMIT_LABEL}). Export only your current holdings and try again.`,
            );
          }
          throw new Error(
            res.status === 504
              ? "The analysis server timed out before responding. Retry in a moment."
              : "The analysis server returned an unexpected response. Retry in a moment.",
          );
        }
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
        setAskHistory([]);
        setPortfolioAsk(null);
        setTab("overview");
        setManagementView("health");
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
    setErrorKind("generic");
    try {
      let res: Response | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const next = await fetch("/sample-zerodha.xlsx", { cache: "no-store" });
          if (next.ok) {
            res = next;
            break;
          }
        } catch {
          // Retry a transient edge/network failure below.
        }
        if (attempt < 2) await wait(700 * (attempt + 1));
      }
      if (!res) {
        throw new Error("The bundled sample file could not be loaded. Please retry.");
      }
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
      const body = JSON.stringify({
        holdings: payload.holdings.map((h) => ({
          symbol: h.symbol,
          isin: h.isin,
          sector: h.sector,
          currentValue: h.currentValue,
          weightPct: h.weightPct,
          isEtf: h.isEtf,
        })),
        surveillance: payload.risk.surveillance?.rows ?? [],
      });
      let ok = false;
      // A cold serverless function or a dropped pooler connection can fail
      // once; retry quietly before showing the retry state.
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        try {
          const res = await fetch("/api/portfolio-flags", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body,
          });
          if (res.ok) {
            setFlags((await res.json()) as FlagsResponse);
            ok = true;
            break;
          }
        } catch {
          // Network hiccup: fall through to the backoff and retry.
        }
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
      }
      if (!ok) setFlags(null);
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

  // The shell header owns the upload affordance; it asks the page to open the
  // hidden file input so parsing stays in one place.
  useEffect(() => {
    const handler = () => inputRef.current?.click();
    window.addEventListener("nivesh:upload", handler);
    return () => window.removeEventListener("nivesh:upload", handler);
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
  const announcements = useAnnouncements(data?.holdings ?? []);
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
            isin: h.isin,
            qty: h.qty,
            avgPrice: h.avgPrice,
            ltp: h.ltp,
            qtyLongTerm: h.qtyLongTerm ?? null,
          })),
          extras: {
            surveillance: data.risk.surveillance?.rows ?? [],
            ledger: diagnostics.ledger ?? null,
            ipo: diagnostics.ipo ?? null,
            contagion: diagnostics.contagion ?? null,
            health: flags?.health ?? null,
            history: askHistory.slice(-6),
          },
        }),
      });
      const json = (await res.json()) as PortfolioResult & ApiError;
      if (!res.ok && json.status !== "refused" && json.status !== "insufficient") {
        setAskErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
        throw new Error(
          json.answer ??
            json.message ??
            (isDatabaseFailure(res, json)
              ? "The brief cache is unavailable. Retry in a moment."
              : json.error ?? "The question could not be answered."),
        );
      }
      setPortfolioAsk(json);
      if (json.answer && json.status !== "error") {
        setAskHistory((prev) => [
          ...prev.slice(-5),
          {
            question: q,
            intent: json.intent,
            entities: json.entities,
            answer: json.answer?.slice(0, 1000),
            factsUsed: json.factsUsed,
          },
        ]);
      }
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

  // The stock drawer pins a contextual question. It closes itself and dispatches
  // this event, so the Ask tab opens with the prompt already running.
  const askRef = useRef<(q: string) => void>(() => {});
  askRef.current = (q) => void askPortfolio(q);
  useEffect(() => {
    const handler = (event: Event) => {
      const prompt = (event as CustomEvent<{ question?: string }>).detail?.question?.trim();
      if (!prompt) return;
      setOpenTicker(null);
      setTab("ask");
      setQuestion(prompt);
      askRef.current(prompt);
    };
    window.addEventListener("nivesh:ask", handler);
    return () => window.removeEventListener("nivesh:ask", handler);
  }, [setTab]);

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
    setManagementView("health");
    setTab("overview");
    scanningRef.current = new Set();
  }
  const clearDataRef = useRef<() => void>(() => {});
  clearDataRef.current = clearData;

  // Clicking the NiveshLens brand resets the workspace to the landing page.
  useEffect(() => {
    const handler = () => clearDataRef.current();
    window.addEventListener("nivesh:go-home", handler);
    return () => window.removeEventListener("nivesh:go-home", handler);
  }, []);

  // The feed's footer action jumps into Ask AI with the filing already named,
  // so the answer starts from this disclosure rather than a blank box.
  const askAboutAnnouncement = useCallback((item: PortfolioAnnouncement) => {
    const prompt = `What does this BSE filing mean for ${item.company} (${item.ticker})? "${item.headline}". Summarise the factual disclosure and what it changes for the business.`;
    window.dispatchEvent(new CustomEvent("nivesh:ask", { detail: { question: prompt } }));
  }, []);

  const scanning = Object.values(scan).some((s) => s === "queued" || s === "scanning");

  const recentIpos =
    diagnostics.ipo && (diagnostics.ipo.overhang.events.length > 0 || diagnostics.ipo.utilization.length > 0)
      ? diagnostics.ipo
      : null;

  return (
    <div className="space-y-5">
      <input
        ref={inputRef}
        type="file"
        accept=".xlsx,.xls,.ods,.csv,.tsv,.txt"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void analyze(file, { source: "upload" });
          e.target.value = "";
        }}
      />

      {!data && (
        <>
          <section className="mx-auto max-w-3xl pt-6 text-center sm:pt-10">
            <p className="mb-3 text-[11px] font-medium uppercase tracking-[0.2em] text-dim">
              Portfolio health checkup · Quote-verified earnings radar
            </p>
            <h1 className="text-balance text-3xl font-semibold tracking-tight text-main sm:text-5xl">
              Own your stocks with open eyes.
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-pretty text-sm leading-relaxed text-sub sm:text-base">
              AI portfolio risk checkup and citation-backed earnings radar for Indian retail investors — zero stock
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
              className={`no-print rounded-2xl border border-dashed px-5 py-8 text-center transition ${
                dragging
                  ? "border-[var(--emerald-text)] bg-[var(--emerald-bg)]"
                  : "border-[var(--border-focus)] bg-[var(--bg-surface)]"
              }`}
            >
              <p className="text-sm font-medium text-main">Drop a holdings file here</p>
              <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
                <button
                  onClick={() => inputRef.current?.click()}
                  disabled={busy}
                  className="btn-ghost min-h-11 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-2.5 text-sm font-medium disabled:opacity-50"
                >
                  {busy ? "Reading…" : "Upload Holdings (.xlsx / .xls / .csv / .ods)"}
                </button>
                <button
                  onClick={() => void loadSample()}
                  disabled={busy}
                  className="btn-primary min-h-11 rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-50"
                >
                  {busy ? "Loading…" : "Load Sample Portfolio"}
                </button>
              </div>
            </div>
          </section>
        </>
      )}

      {error && (
        <div
          role="alert"
          className={`mx-auto mt-4 max-w-3xl rounded-2xl border px-4 py-3 text-sm ${
            errorKind === "db"
              ? "border-[var(--amber-edge)] bg-[var(--amber-bg)] text-[var(--amber-text)]"
              : "border-[var(--rose-edge)] bg-[var(--rose-bg)] text-[var(--rose-text)]"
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
            busy={busy}
            onLoadSample={() => void loadSample()}
            onClear={clearData}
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
                {/* Every panel stays mounted so the printed report contains the
                    whole workspace, not just the view that happens to be open. */}
                <div role="tabpanel" aria-label="Workspace section" className="space-y-5">
                  <div className={tab === "overview" ? undefined : "tab-offscreen"}>
                    <OverviewTab
                      data={data}
                      scan={scan}
                      newlyIndexed={newlyIndexed}
                      scanning={scanning}
                      onScan={(ticker) => void scanTicker(ticker)}
                      onOpen={setOpenTicker}
                      onNavigate={(next) => {
                        if (next === "ipo") setManagementView("health");
                        setTab(next);
                      }}
                      health={flags?.health ?? null}
                      healthLoading={flagsLoading}
                      taxSavings={tax.netTaxSavingsInr}
                      contagion={diagnostics.contagion}
                      contagionLoading={diagnostics.loading}
                      announcements={announcements}
                      onViewAnnouncements={() => {
                        // Start from an unfiltered feed; the window the user
                        // picked stays as-is.
                        setAnnouncementViewKey((key) => key + 1);
                        setManagementView("announcements");
                        setTab("ipo");
                      }}
                      onAskAnnouncement={askAboutAnnouncement}
                      onRetryHealth={() => void loadPortfolioFlags(data)}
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
                    <section className="space-y-4">
                      <div>
                        <h1 className="text-xl font-semibold tracking-tight text-main">
                          Management &amp; earnings signals
                        </h1>
                        <p className="mt-1 text-sm text-sub">
                          The flags across your holdings, what management promised, and what the quarters actually
                          delivered.
                        </p>
                      </div>

                      <div
                        role="tablist"
                        aria-label="Management views"
                        className="flex flex-wrap items-center gap-1"
                      >
                        {MANAGEMENT_VIEWS.map((view) => (
                          <button
                            key={view.id}
                            type="button"
                            role="tab"
                            aria-selected={managementView === view.id}
                            onClick={() => setManagementView(view.id)}
                            className={`rounded-lg px-3 py-1.5 text-[11.5px] font-medium transition ${
                              managementView === view.id
                                ? "tint-neutral"
                                : "text-sub hover:bg-[var(--bg-hover)] hover:text-main"
                            }`}
                          >
                            {view.label}
                          </button>
                        ))}
                      </div>

                      {diagnostics.error && managementView !== "announcements" && (
                        <p className="break-words rounded-xl border border-[var(--amber-edge)] bg-[var(--amber-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--amber-text)]">
                          {diagnostics.error}
                        </p>
                      )}

                      {managementView === "health" && (
                        <>
                          <PortfolioHealthCard
                            health={flags?.health ?? null}
                            loading={flagsLoading}
                            variant="full"
                            onOpen={setOpenTicker}
                            onRetry={() => void loadPortfolioFlags(data)}
                          />
                          <PromiseDeliveryLedger ledger={diagnostics.ledger} loading={diagnostics.loading} />
                        </>
                      )}

                      {managementView === "announcements" && (
                        <AnnouncementsFeed
                          key={announcementViewKey}
                          state={announcements}
                          holdings={data.holdings}
                          onAsk={askAboutAnnouncement}
                        />
                      )}

                      {managementView === "ipo" &&
                        (recentIpos ? (
                          <RecentIposPanel data={recentIpos} />
                        ) : (
                          <p className="rounded-xl bg-[var(--bg-subtle)] px-4 py-6 text-center text-[11px] leading-relaxed text-sub">
                            No recent IPO or Reg-32 lock-in records for these holdings.
                          </p>
                        ))}
                    </section>
                  </div>

                  <div className={tab === "tax" ? undefined : "tab-offscreen"}>
                    <section className="space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h1 className="text-xl font-semibold tracking-tight text-main">Tax Savings</h1>
                          <p className="mt-1 text-sm text-sub">
                            Harvest short-term losses before 31 March and see exchange surveillance flags.
                          </p>
                        </div>
                        <span className="text-[10px] font-medium uppercase tracking-wide text-dim">
                          Estimate, not advice
                        </span>
                      </div>
                      <TaxSurveillancePanel tax={tax} surveillance={data.risk.surveillance} />
                    </section>
                  </div>

                  <div className={tab === "ask" ? undefined : "tab-offscreen"}>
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
          <p className="text-sm font-semibold text-[var(--amber-text)]">Confirm columns to see the risk report</p>
          <p className="mt-1 break-words text-xs leading-relaxed text-sub">
            Read <span className="money">{data.meta.rowCount}</span> holdings from “{data.meta.sheetName}”. The
            columns were mapped into the standard template — check them before trusting the numbers.
          </p>
        </div>
        <button
          onClick={onDismiss}
          className="shrink-0 rounded-lg border border-[var(--border-hairline)] px-3 py-1.5 text-xs font-medium text-sub transition hover:border-[var(--border-focus)] hover:text-main"
        >
          Looks right — show report
        </button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {CONFIRM_FIELDS.map((field) => (
          <label key={field.key} className="block min-w-0 text-[11px] font-medium text-sub">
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
              className="input-clean mt-1 w-full min-w-0 rounded-lg px-2 py-2 text-xs"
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
          className="btn-primary min-h-11 rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-40"
        >
          {busy ? "Recomputing…" : "Confirm Columns"}
        </button>
        <span className="text-[11px] leading-relaxed text-dim">
          {canConfirm
            ? "Required: symbol, quantity, and either (avg price + current price) or (invested + current value)."
            : "Pick symbol, quantity and a price pair to enable confirmation."}
        </span>
      </div>
    </section>
  );
}
