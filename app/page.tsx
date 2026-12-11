"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnKey } from "@/lib/parser";
import type { HoldingComputed, HoldingsFileMeta, RiskReport } from "@/lib/types";
import { computeTax, type TaxSummary } from "@/lib/taxEngine";
import type { ContagionResult } from "@/lib/contagionEngine";
import { ContagionPanel } from "./components/ContagionPanel";
import {
  IpoAccountabilityPanel,
  type IpoAccountabilityResponse,
  type PromiseLedgerResponse,
} from "./components/IpoAccountabilityPanel";
import { TaxSurveillancePanel } from "./components/TaxSurveillancePanel";
import { MiniStat, money } from "./components/ui";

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
  category: string;
}

interface VerifiedGuidance {
  text: string;
  quote: string;
  pageNumber: number;
  sourceUrl: string;
  sourceTitle: string;
}

interface AgentRun {
  bullets: VerifiedBullet[];
  guidance: VerifiedGuidance | null;
  dropped: Array<{ reason: string; claim: string; quote: string; pageNumber: number }>;
  provider: string | null;
  latencyMs: number;
  error?: string;
}

interface Fundamentals {
  source: string;
  fetchedAt: string;
  asOf: string;
  marketCapCr: number | null;
  price: number | null;
  pe: number | null;
  roe: number | null;
  roce: number | null;
  debtToEquity: number | null;
  quarters: Array<{ label: string; salesCr: number | null; opmPct: number | null }>;
  promoter: {
    latestPct: number;
    fourQ: Array<{ label: string; pct: number }>;
    changeBps: number | null;
    pledgePct: number | null;
  } | null;
}

interface Announcement {
  date: string | null;
  headline: string;
  summary?: string | null;
  pdfUrl: string | null;
  source: string;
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
  tone: { label: string; summary: string };
  totals: { verified: number; dropped: number; replaced: number; pageMismatches: number };
  provider: string | null;
  latencyMs: number;
  fundamentals?: Fundamentals | null;
  announcements?: Announcement[];
  cached?: boolean;
  cachedAt?: string;
}

interface Citation {
  quote: string;
  pageNumber: number;
  claimedPageNumber?: number;
  pageMatched?: boolean;
  sourceUrl: string;
  sourceTitle?: string;
  headline?: string;
  category?: string;
  ticker?: string;
}

interface AskResult {
  status: "refused" | "answered" | "insufficient" | "not_indexed" | "error" | "degraded";
  answer: string;
  citations: Citation[];
  detail?: string;
  provider?: string;
  latencyMs?: number;
  verification?: {
    passed: boolean;
    verified_claims: number;
    citations_checked: number;
    tolerance_pct: number;
    unverified_claims: Array<{ claim: string; reason: string; expected?: string }>;
  };
}

interface ThemeStock {
  ticker: string;
  company: string;
  pageNumber: number;
  quote: string;
  headline: string;
  claim: string;
  sourceUrl: string;
  sourceTitle: string;
  exposureInr: number;
  weightPct: number;
}

interface Theme {
  id: string;
  category: string;
  label: string;
  shared: boolean;
  exposureInr: number;
  exposurePct: number;
  shareOfEquityPct: number;
  stockCount: number;
  stocks: ThemeStock[];
}

interface FlagsResponse {
  totals: { totalValue: number; equityValue: number; holdings: number; equityHoldings: number };
  coverage: { indexed: number; equityHoldings: number; unindexed: number };
  themes: Theme[];
  promoter: Array<{
    ticker: string;
    company: string;
    latestPct: number;
    changeBps: number | null;
    pledgePct: number | null;
    exposureInr?: number;
    exposurePct: number;
    message: string;
  }>;
  portfolioPe: { pe: number | null; niftyPe: number; premiumPct: number | null; coveredValuePct: number };
}

interface PortfolioResult {
  status: "answered" | "insufficient" | "refused" | "error";
  answer: string;
  citations: Citation[];
  basis: "deterministic" | "model" | "guardrail" | "none";
  provider?: string;
  latencyMs?: number;
  detail?: string;
  verification?: AskResult["verification"];
}

interface ApiError {
  error?: string;
  message?: string;
  detail?: string;
  status?: string;
}

type ScanState = "queued" | "scanning" | "indexed" | "no_filing" | "failed";

/* -------------------------------------------------------------- formatting */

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

function dateLabel(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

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
  const [flags, setFlags] = useState<FlagsResponse | null>(null);
  const [flagsLoading, setFlagsLoading] = useState(false);
  const [question, setQuestion] = useState("");
  const [portfolioAsk, setPortfolioAsk] = useState<PortfolioResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [askErrorKind, setAskErrorKind] = useState<"db" | "generic">("generic");
  const inputRef = useRef<HTMLInputElement>(null);
  const scannedKeys = useRef<Set<string>>(new Set());

  const analyze = useCallback(
    async (file: File, controls?: { sheet?: string; mapping?: Partial<Record<ColumnKey, string>> }) => {
      setBusy(true);
      setError(null);
      setPortfolioAsk(null);
      setAskError(null);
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
        setNewlyIndexed(new Set());
        setScan({});
        setFlags(null);
      } catch (err) {
        setData(null);
        setError(err instanceof Error ? err.message : "Could not analyse this file.");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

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

  /**
   * One-click showcase. The server builds it from the anonymised DEMO-USER
   * file plus live bhavcopy closes; no personal client id or PAN is involved.
   */
  async function loadDemo() {
    setBusy(true);
    setError(null);
    setPortfolioAsk(null);
    setAskError(null);
    setLastFile(null);
    try {
      const res = await fetch("/api/demo-portfolio", { cache: "no-store" });
      const json = (await res.json()) as AnalyzeResponse & ApiError;
      if (!res.ok) {
        setErrorKind(isDatabaseFailure(res, json) ? "db" : "generic");
        throw new Error(json.message ?? "The demo portfolio could not be loaded.");
      }
      setPendingFile(null);
      setData(json);
      setNewlyIndexed(new Set());
      setScan({});
      setFlags(null);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "The demo portfolio could not be loaded.");
      setErrorKind("generic");
    } finally {
      setBusy(false);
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
      if (res.ok) setFlags(json);
      else setFlags(null);
    } catch {
      setFlags(null);
    } finally {
      setFlagsLoading(false);
    }
  }

  // Auto-scan every non-ETF holding that is not indexed yet, two at a time.
  useEffect(() => {
    if (!data) return;
    const unindexed = data.holdings
      .filter((h) => !h.isEtf && !h.indexed && !newlyIndexed.has(h.symbol))
      .map((h) => h.symbol.toUpperCase());
    const key = `${data.holdings.map((h) => h.symbol).join(",")}|${unindexed.join(",")}`;
    if (scannedKeys.current.has(key) || unindexed.length === 0) return;
    scannedKeys.current.add(key);

    let cancelled = false;
    const queue = [...unindexed];
    setScan((prev) => {
      const next = { ...prev };
      for (const t of queue) if (!next[t]) next[t] = "queued";
      return next;
    });

    const worker = async () => {
      for (;;) {
        if (cancelled) return;
        const ticker = queue.shift();
        if (!ticker) return;
        setScan((prev) => ({ ...prev, [ticker]: "scanning" }));
        try {
          const res = await fetch("/api/index-stock", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ticker }),
          });
          const json = (await res.json()) as {
            status?: string;
            error?: string;
            brief?: unknown;
            warnings?: string[];
          };
          if (cancelled) return;
          if (res.ok && (json.status === "indexed" || json.status === "cached")) {
            setScan((prev) => ({ ...prev, [ticker]: "indexed" }));
            if (json.brief) {
              setNewlyIndexed((prev) => new Set(prev).add(ticker));
            }
          } else if (res.ok && json.status === "no_filing_available") {
            setScan((prev) => ({ ...prev, [ticker]: "no_filing" }));
          } else {
            setScan((prev) => ({ ...prev, [ticker]: "failed" }));
          }
        } catch {
          if (!cancelled) setScan((prev) => ({ ...prev, [ticker]: "failed" }));
        }
      }
    };

    void Promise.all([worker(), worker()]);
    return () => {
      cancelled = true;
    };
    // `newlyIndexed` is intentionally excluded: scans update it as they finish,
    // and including it would restart the whole queue on every result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  useEffect(() => {
    if (!data) return;
    void loadPortfolioFlags(data);
  }, [data, newlyIndexed]);

  useEffect(() => {
    const handler = () => setOpenTicker(null);
    window.addEventListener("nivesh:save-report", handler);
    return () => window.removeEventListener("nivesh:save-report", handler);
  }, []);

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
    scannedKeys.current = new Set();
  }

  const scanning = Object.values(scan).some((s) => s === "queued" || s === "scanning");

  return (
    <div className="pt-10 sm:pt-14">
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
          className={`no-print rounded-2xl border-2 border-dashed bg-[#121821] px-4 py-7 text-center transition sm:px-6 sm:py-9 ${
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
            maths runs. Filings are discovered and parsed automatically—you never upload a PDF.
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
            <button
              onClick={() => void loadDemo()}
              disabled={busy}
              className="min-h-11 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-4 py-2.5 text-sm font-semibold text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50"
            >
              Load Demo Portfolio
            </button>
          </div>
          <p className="mt-4 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
            <span>In-memory only</span>
            <span aria-hidden>·</span>
            <span>Zero holdings stored</span>
            <span aria-hidden>·</span>
            <button
              onClick={clearData}
              disabled={!data}
              className="min-h-7 rounded px-1 font-medium text-slate-300 underline decoration-white/20 underline-offset-2 transition hover:text-emerald-300 disabled:opacity-60"
            >
              Clear Data
            </button>
          </p>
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

      {data && !data.meta.autoMapped && (
        <Report
          data={data}
          newlyIndexed={newlyIndexed}
          scan={scan}
          scanning={scanning}
          flags={flags}
          flagsLoading={flagsLoading}
          onOpen={setOpenTicker}
          question={question}
          setQuestion={setQuestion}
          asking={asking}
          askResult={portfolioAsk}
          askError={askError}
          askErrorKind={askErrorKind}
          onSubmitAsk={submitPortfolioQuestion}
          onAskChip={askChip}
        />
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
    <section className="mx-auto mt-5 max-w-3xl rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-4 sm:px-5">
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

/* ---------------------------------------------------------------- report */

function Report({
  data,
  newlyIndexed,
  scan,
  scanning,
  flags,
  flagsLoading,
  onOpen,
  question,
  setQuestion,
  asking,
  askResult,
  askError,
  askErrorKind,
  onSubmitAsk,
  onAskChip,
}: {
  data: AnalyzeResponse;
  newlyIndexed: Set<string>;
  scan: Record<string, ScanState>;
  scanning: boolean;
  flags: FlagsResponse | null;
  flagsLoading: boolean;
  onOpen: (ticker: string) => void;
  question: string;
  setQuestion: (q: string) => void;
  asking: boolean;
  askResult: PortfolioResult | null;
  askError: string | null;
  askErrorKind: "db" | "generic";
  onSubmitAsk: (e?: React.FormEvent) => void;
  onAskChip: (chip: string) => void;
}) {
  const { risk, holdings, meta } = data;
  const equity = holdings.filter((h) => !h.isEtf);
  const indexedCount = equity.filter((h) => h.indexed || newlyIndexed.has(h.symbol)).length;
  const coveragePct = equity.length > 0 ? (indexedCount / equity.length) * 100 : 0;
  const pending = Object.entries(scan).filter(([, s]) => s === "queued" || s === "scanning");

  const colorFor = (sector: string) => {
    const idx = risk.sectors.findIndex((s) => s.sector === sector);
    return SECTOR_COLORS[(idx < 0 ? 0 : idx) % SECTOR_COLORS.length];
  };

  return (
    <div className="mt-10 space-y-7 sm:space-y-9">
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

      {/* coverage + live auto-fetch */}
      <section className="no-print rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">Earnings radar coverage</h2>
          <span className="money text-[11px] text-slate-400">
            {indexedCount}/{equity.length} equity holdings indexed
          </span>
        </div>
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-white/5">
          <div
            className="h-full rounded-full bg-emerald-400 transition-all duration-500"
            style={{ width: `${Math.min(100, coveragePct)}%` }}
          />
        </div>
        <div className="mt-2 flex flex-col gap-1 text-[11px] leading-relaxed text-slate-500 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <span>
            Auto-fetching missing filings from Screener/BSE, two stocks at a time. No PDF is uploaded by you.
          </span>
          <span className="money">{coveragePct.toFixed(0)}%</span>
        </div>
        {pending.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {pending.map(([ticker, state]) => (
              <span
                key={ticker}
                className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] ${
                  state === "scanning"
                    ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                    : "border-white/10 bg-white/5 text-slate-400"
                }`}
              >
                {state === "scanning" && (
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                )}
                {ticker} {state === "scanning" ? "scanning…" : "queued"}
              </span>
            ))}
          </div>
        )}
        {!scanning && Object.keys(scan).length > 0 && (
          <p className="mt-2 text-[11px] text-slate-500">
            Auto-scan finished. {Object.values(scan).filter((s) => s === "indexed").length} newly indexed ·{" "}
            {Object.values(scan).filter((s) => s === "no_filing").length} with no filing ·{" "}
            {Object.values(scan).filter((s) => s === "failed").length} failed.
          </p>
        )}
      </section>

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

        <Kpi label="Weighted portfolio P/E">
          <p className="money text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            {risk.portfolioPe.pe !== null ? `${risk.portfolioPe.pe.toFixed(1)}x` : "—"}
          </p>
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">
            {risk.portfolioPe.pe !== null
              ? `${risk.portfolioPe.premiumPct !== null && risk.portfolioPe.premiumPct >= 0 ? "+" : ""}${risk.portfolioPe.premiumPct?.toFixed(1)}% vs ${risk.portfolioPe.niftyPe}x Nifty · ${risk.portfolioPe.coveredWeightPct.toFixed(0)}% covered`
              : `Only ${risk.portfolioPe.coveredWeightPct.toFixed(0)}% of equity has P/E data`}
          </p>
        </Kpi>

        <Kpi label={`15% drop · ${risk.stress15Pct.worstSector}`}>
          <p className="money text-xl font-semibold tracking-tight text-rose-400 sm:text-2xl">
            −{money.format(risk.stress15Pct.lossInr)}
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            <span className="money">{risk.stress15Pct.lossPctOfPortfolio.toFixed(2)}%</span> of total value ·{" "}
            <span className="money">{risk.concentration.top2StockConcentrationPct.toFixed(1)}%</span> in top two
            stocks
          </p>
        </Kpi>
      </section>

      <DiagnosticsPanel holdings={holdings} risk={risk} />

      <TriageCard risk={risk} />

      <CrossRiskCard
        flags={flags}
        loading={flagsLoading}
        onOpen={onOpen}
        portfolioPe={risk.portfolioPe}
        promoterRadar={risk.promoterRadar}
      />

      <SurveillanceCard surveillance={risk.surveillance} />

      <p className="px-1 text-[10px] leading-relaxed text-slate-500">
        <span className="font-medium text-slate-400">Reported</span> = verbatim quote from a source
        filing · <span className="font-medium text-slate-400">Deterministic</span> = rupee/% math
        computed in code · <span className="font-medium text-slate-400">AI</span> = cited synthesis
        over retrieved excerpts only.
      </p>

      <WealthDrivers risk={risk} />

      <PortfolioAsk
        question={question}
        setQuestion={setQuestion}
        asking={asking}
        result={askResult}
        error={askError}
        errorKind={askErrorKind}
        onSubmit={onSubmitAsk}
        onChip={onAskChip}
        onOpen={onOpen}
      />

      <section>
        <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Holdings</h2>
          <span className="text-[11px] text-slate-500">
            Open a drawer for fundamentals, tone, categorised bullets, filings and a per-stock ask.
          </span>
        </div>

        <div className="md:overflow-hidden md:rounded-2xl md:border md:border-white/10 md:bg-[#121821]">
          <div className="hidden grid-cols-[1.5fr_repeat(3,1fr)_auto] gap-3 border-b border-white/10 px-4 py-2.5 text-[11px] font-medium uppercase tracking-wide text-slate-500 md:grid">
            <span>Holding</span>
            <span className="text-right">Value</span>
            <span className="text-right">P&amp;L</span>
            <span className="text-right">Weight</span>
            <span className="w-36 text-right">Deep dive</span>
          </div>

          <ul className="space-y-3 md:space-y-0 md:divide-y md:divide-white/10">
            {holdings.map((h) => {
              const state = scan[h.symbol] ?? (h.indexed ? "indexed" : undefined);
              const isIndexed = h.indexed || newlyIndexed.has(h.symbol) || state === "indexed";
              return (
                <li
                  key={h.symbol}
                  className="rounded-2xl border border-white/10 bg-[#121821] p-4 md:rounded-none md:border-0 md:p-0"
                >
                  <div className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-[1.5fr_repeat(3,1fr)_auto] md:items-center md:px-4 md:py-3">
                    <div className="col-span-2 min-w-0 md:col-span-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-100">{h.symbol}</span>
                        {h.isEtf ? (
                          <Badge tone="etf">ETF</Badge>
                        ) : isIndexed ? (
                          <Badge tone="indexed">Indexed</Badge>
                        ) : state === "scanning" || state === "queued" ? (
                          <Badge tone="scan">Scanning</Badge>
                        ) : state === "no_filing" ? (
                          <Badge tone="unindexed">No filing</Badge>
                        ) : state === "failed" ? (
                          <Badge tone="unindexed">Scan failed</Badge>
                        ) : (
                          <Badge tone="unindexed">Unindexed</Badge>
                        )}
                      </div>
                      <p className="mt-0.5 break-words text-[11px] text-slate-500">
                        {h.sector} · {h.qty} qty · avg <span className="money">{money2.format(h.avgPrice)}</span>
                      </p>
                    </div>

                    <div className="min-w-0 text-xs md:text-right">
                      <span className="block text-[10px] uppercase tracking-wide text-slate-500 md:hidden">Value</span>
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

                    <div className="col-span-2 mt-1 md:col-span-1 md:mt-0 md:w-36 md:text-right">
                      {h.isEtf ? (
                        <span className="text-[11px] text-slate-500">No earnings call</span>
                      ) : isIndexed ? (
                        <button
                          onClick={() => onOpen(h.symbol)}
                          className="min-h-10 w-full rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300 md:w-auto"
                        >
                          Open deep dive
                        </button>
                      ) : state === "no_filing" ? (
                        <span className="text-[11px] text-amber-300/80">No filing found</span>
                      ) : state === "failed" ? (
                        <span className="text-[11px] text-rose-300/80">Auto-scan failed</span>
                      ) : (
                        <span className="text-[11px] text-slate-500">Waiting for transcript…</span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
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

      <SectorCard risk={risk} colorFor={colorFor} />
    </div>
  );
}

/* ------------------------------------------------------------ risk cards */
function DiagnosticsPanel({ holdings, risk }: { holdings: ApiHolding[]; risk: RiskReport }) {
  const [tab, setTab] = useState<"exposure" | "ipo" | "tax">("exposure");
  const [contagion, setContagion] = useState<ContagionResult | null>(null);
  const [ipo, setIpo] = useState<IpoAccountabilityResponse | null>(null);
  const [ledger, setLedger] = useState<PromiseLedgerResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const requestKey = holdings
    .map((h) => `${h.symbol}:${h.isin}:${Math.round(h.currentValue)}`)
    .join("|");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const payload = holdings.map((h) => ({
      symbol: h.symbol,
      isin: h.isin,
      sector: h.sector,
      currentValue: h.currentValue,
      weightPct: h.weightPct,
      isEtf: h.isEtf,
    }));
    const post = (url: string) =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holdings: payload }),
      });

    void Promise.all([post("/api/contagion"), post("/api/ipo-accountability"), post("/api/promise-ledger")])
      .then(async ([cRes, iRes, lRes]) => {
        const cJson = (await cRes.json()) as ContagionResult & ApiError;
        const iJson = (await iRes.json()) as IpoAccountabilityResponse & ApiError;
        const lJson = (await lRes.json()) as PromiseLedgerResponse & ApiError;
        if (cancelled) return;
        const failed = !cRes.ok || !iRes.ok || !lRes.ok;
        if (failed) {
          setError(
            [cJson, iJson, lJson]
              .map((j) => j.message ?? j.error)
              .filter(Boolean)
              .slice(0, 1)
              .join(" ") || "The diagnostic engines could not be reached.",
          );
        }
        if (cRes.ok) setContagion(cJson);
        if (iRes.ok) setIpo(iJson);
        if (lRes.ok) setLedger(lJson);
      })
      .catch(() => {
        if (!cancelled) setError("The diagnostic engines could not be reached. Retry in a moment.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const tax: TaxSummary = useMemo(
    () =>
      computeTax(
        holdings.map((h) => ({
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
      ),
    [holdings],
  );

  const tabs = [
    { id: "exposure" as const, label: "True exposure" },
    { id: "ipo" as const, label: "IPO & promises" },
    { id: "tax" as const, label: "Tax & surveillance" },
  ];

  return (
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-slate-100">Diagnostic X-rays</h2>
          <p className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-500">
            True economics, IPO accountability and FY26–27 tax math. Every number is computed in code.
          </p>
        </div>
        {loading && <span className="text-[11px] text-emerald-300">Loading engines…</span>}
      </div>

      <div role="tablist" aria-label="Diagnostic modules" className="mt-4 grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-[#0B0F14] p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`min-h-9 rounded-lg px-2 py-1.5 text-[11px] font-medium transition sm:text-xs ${
              tab === t.id ? "bg-emerald-400 text-slate-950" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <p className="mt-3 break-words rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
          {error}
        </p>
      )}

      <div className="mt-4">
        {tab === "exposure" && <ContagionPanel data={contagion} loading={loading} />}
        {tab === "ipo" && <IpoAccountabilityPanel data={ipo} ledger={ledger} loading={loading} />}
        {tab === "tax" && <TaxSurveillancePanel tax={tax} surveillance={risk.surveillance} />}
      </div>
    </section>
  );
}

function TriageCard({ risk }: { risk: RiskReport }) {
  const styles = {
    "Needs Attention": {
      box: "border-rose-400/25 bg-rose-400/[0.06]",
      chip: "bg-rose-400/15 text-rose-300",
      dot: "bg-rose-400",
    },
    "Watch Closely": {
      box: "border-amber-400/25 bg-amber-400/[0.06]",
      chip: "bg-amber-400/15 text-amber-300",
      dot: "bg-amber-400",
    },
    "Looking Steady": {
      box: "border-emerald-400/25 bg-emerald-400/[0.06]",
      chip: "bg-emerald-400/15 text-emerald-300",
      dot: "bg-emerald-400",
    },
  } as const;

  return (
    <section>
      <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
        <h2 className="text-sm font-semibold text-slate-100">Portfolio triage</h2>
        <span className="text-[11px] text-slate-500">Deterministic thresholds · no model opinion</span>
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        {risk.triage.map((bucket) => {
          const s = styles[bucket.bucket];
          return (
            <div key={bucket.bucket} className={`min-w-0 rounded-2xl border p-4 ${s.box}`}>
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  <span className={`h-2 w-2 rounded-full ${s.dot}`} />
                  {bucket.bucket}
                </p>
                <span className={`money rounded-full px-2 py-0.5 text-[11px] ${s.chip}`}>{bucket.count}</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">{bucket.message}</p>
              {bucket.items.length > 0 ? (
                <ul className="mt-2 space-y-1.5">
                  {bucket.items.slice(0, 4).map((item) => (
                    <li key={item} className="break-words text-[11px] leading-relaxed text-slate-400">
                      • {item}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function CrossRiskCard({
  flags,
  loading,
  onOpen,
  portfolioPe,
  promoterRadar,
}: {
  flags: FlagsResponse | null;
  loading: boolean;
  onOpen: (ticker: string) => void;
  portfolioPe: RiskReport["portfolioPe"];
  promoterRadar: RiskReport["promoterRadar"];
}) {
  const themes = flags?.themes ?? [];
  return (
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
        <h2 className="text-sm font-semibold text-slate-100">Cross-sector risk &amp; promoter radar</h2>
        <span className="money text-[11px] text-slate-500">
          {flags ? `${flags.coverage.indexed}/${flags.coverage.equityHoldings} indexed` : "Aggregating…"}
        </span>
      </div>

      {loading && !flags ? (
        <div className="mt-4 space-y-2" aria-label="Loading shared risks">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-white/5" />
          ))}
        </div>
      ) : themes.length === 0 ? (
        <p className="mt-3 text-xs leading-relaxed text-slate-500">
          No shared, quote-verified red flag is cached yet. As holdings finish auto-scanning, common themes appear
          here with exact rupee exposure.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {themes.slice(0, 3).map((theme) => (
            <li key={theme.id} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="min-w-0 break-words text-xs font-semibold text-slate-200">
                  {theme.label}
                  <span className="ml-2 rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                    {theme.shared ? "shared" : "single stock"}
                  </span>
                </p>
                <span className="money shrink-0 text-xs text-amber-300">
                  {money.format(theme.exposureInr)} · {theme.exposurePct}%
                </span>
              </div>
              <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">
                {theme.stockCount} holding{theme.stockCount === 1 ? "" : "s"} ·{" "}
                {theme.stocks.map((s) => s.ticker).join(", ")} · {theme.shareOfEquityPct}% of equity
              </p>
              {theme.stocks[0] && (
                <details className="mt-2 text-[11px]">
                  <summary className="cursor-pointer text-emerald-400">
                    {theme.stocks[0].headline} · [{theme.stocks[0].ticker} · Page {theme.stocks[0].pageNumber}]
                  </summary>
                  <p className="mt-1 break-words text-slate-400">{theme.stocks[0].claim}</p>
                  <blockquote className="mt-1 break-words border-l-2 border-emerald-400/30 pl-2 italic text-slate-500">
                    “{theme.stocks[0].quote}”
                  </blockquote>
                  <button
                    onClick={() => onOpen(theme.stocks[0].ticker)}
                    className="mt-2 min-h-8 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300"
                  >
                    Open {theme.stocks[0].ticker} brief
                  </button>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 grid gap-3 border-t border-white/10 pt-4 lg:grid-cols-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-200">Weighted P/E vs Nifty</p>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
            {portfolioPe.pe !== null ? (
              <>
                <span className="money text-slate-200">{portfolioPe.pe.toFixed(1)}x</span> across{" "}
                {portfolioPe.coveredWeightPct.toFixed(0)}% of equity, versus a stated{" "}
                <span className="money">{portfolioPe.niftyPe}x</span> Nifty reference
                {portfolioPe.premiumPct !== null
                  ? ` (${portfolioPe.premiumPct >= 0 ? "+" : ""}${portfolioPe.premiumPct.toFixed(1)}%)`
                  : ""}
                . This is arithmetic, not a valuation call.
              </>
            ) : (
              portfolioPe.note
            )}
          </p>
        </div>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-200">Promoter holding</p>
          {promoterRadar.length === 0 ? (
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              No promoter shareholding data is cached for these holdings yet.
            </p>
          ) : (
            <ul className="mt-1 space-y-2">
              {promoterRadar.slice(0, 4).map((p) => (
                <li key={p.symbol} className="flex min-w-0 items-start gap-2 text-[11px] leading-relaxed text-slate-400">
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                      p.severity === "high"
                        ? "bg-rose-400/10 text-rose-300"
                        : p.severity === "watch"
                          ? "bg-amber-400/10 text-amber-300"
                          : "bg-white/5 text-slate-400"
                    }`}
                  >
                    {p.severity}
                  </span>
                  <span className="min-w-0 break-words">{p.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      {flags?.promoter && flags.promoter.length > 0 && (
        <div className="mt-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] px-3 py-2">
          <p className="text-[11px] font-medium text-amber-300">Promoter selling or pledge flagged</p>
          <ul className="mt-1 space-y-1">
            {flags.promoter.map((p) => (
              <li key={p.ticker} className="break-words text-[11px] leading-relaxed text-slate-400">
                {p.message} ({money.format(p.exposureInr ?? 0)} exposure)
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function WealthDrivers({ risk }: { risk: RiskReport }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
        <h2 className="text-sm font-semibold text-slate-100">Wealth drivers vs sub-2% noise</h2>
        <span className="text-[11px] text-slate-500">Absolute P&amp;L contribution, not a forecast</span>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        {risk.wealthDrivers.top.map((d) => (
          <div key={d.symbol} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-xs font-semibold text-slate-200">{d.symbol}</span>
              <span className={`money shrink-0 text-[11px] ${tone(d.pnl)}`}>{signedMoney(d.pnl)}</span>
            </div>
            <p className="money mt-1 text-[11px] text-slate-500">
              {d.contributionPct.toFixed(1)}% of all absolute P&amp;L · {d.weightPct.toFixed(1)}% weight
            </p>
          </div>
        ))}
      </div>
      <p className="mt-3 break-words text-[11px] leading-relaxed text-slate-500">
        {risk.wealthDrivers.note}
        {risk.wealthDrivers.noise.length > 0
          ? ` ${risk.wealthDrivers.noise.length} holding${risk.wealthDrivers.noise.length === 1 ? "" : "s"} sit under 2% (${risk.wealthDrivers.noise
              .slice(0, 4)
              .map((n) => n.symbol)
              .join(", ")}${risk.wealthDrivers.noise.length > 4 ? "…" : ""}).`
          : ""}
      </p>
    </section>
  );
}

function PortfolioAsk({
  question,
  setQuestion,
  asking,
  result,
  error,
  errorKind,
  onSubmit,
  onChip,
  onOpen,
}: {
  question: string;
  setQuestion: (q: string) => void;
  asking: boolean;
  result: PortfolioResult | null;
  error: string | null;
  errorKind: "db" | "generic";
  onSubmit: (e?: React.FormEvent) => void;
  onChip: (chip: string) => void;
  onOpen: (ticker: string) => void;
}) {
  const chips = [
    "What are the biggest shared risks?",
    "Which holding drives my returns most?",
    "Should I sell my worst performer?",
  ];
  return (
    <section className="rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.04] p-4 sm:p-5">
      <h2 className="text-sm font-semibold text-slate-100">Ask your whole portfolio</h2>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
        Grounded in the deterministic risk summary, cached fundamentals and quote-verified briefs. Advice prompts
        are refused first. Unsupported questions are withheld, not guessed.
      </p>
      <form onSubmit={onSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          maxLength={500}
          placeholder="e.g. What are the biggest shared risks?"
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
      <div className="mt-2 flex flex-wrap gap-2">
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => onChip(chip)}
            disabled={asking}
            className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300 disabled:opacity-50"
          >
            {chip}
          </button>
        ))}
      </div>

      {asking && (
        <div className="mt-3 space-y-2" aria-label="Loading portfolio answer">
          <div className="h-3 w-11/12 animate-pulse rounded bg-white/5" />
          <div className="h-3 w-8/12 animate-pulse rounded bg-white/5" />
        </div>
      )}

      {error && !asking && (
        <div
          role="alert"
          className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
            errorKind === "db"
              ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
              : "border-rose-400/30 bg-rose-400/10 text-rose-200"
          }`}
        >
          <p className="font-medium">{errorKind === "db" ? "Brief cache unavailable" : "Answer withheld"}</p>
          <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{error}</p>
        </div>
      )}

      {result && !asking && (
        <div
          className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
            result.status === "refused"
              ? "border-amber-400/30 bg-amber-400/10 text-amber-100"
              : result.status === "insufficient" || result.status === "error"
                ? "border-white/10 bg-white/5 text-slate-300"
                : "border-emerald-400/25 bg-emerald-400/[0.07] text-slate-100"
          }`}
        >
          {result.status === "refused" && (
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
              SEBI guardrail · refused
            </p>
          )}
          {result.status === "insufficient" && (
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              Withheld · no verified basis
            </p>
          )}
          <p className="break-words leading-relaxed">
            <PortfolioAnswerText text={result.answer} onOpen={onOpen} />
          </p>
          {result.citations.length > 0 && (
            <div className="mt-3 space-y-2">
              {result.citations.map((c, i) => (
                <details key={`${c.ticker}-${c.pageNumber}-${i}`} className="rounded-lg border border-white/10 bg-[#0B0F14] px-3 py-2 text-xs">
                  <summary className="flex cursor-pointer items-center justify-between gap-2 text-slate-300">
                    <span className="text-emerald-400">
                      [{c.ticker} · Page {c.pageNumber}]
                    </span>
                    <span className="text-[10px] text-slate-500">{c.headline ?? "verified quote"}</span>
                  </summary>
                  <blockquote className="mt-2 break-words border-l-2 border-emerald-400/40 pl-3 text-[11px] italic leading-relaxed text-slate-400">
                    “{c.quote}”
                  </blockquote>
                  {c.ticker && (
                    <button
                      onClick={() => onOpen(c.ticker as string)}
                      className="mt-2 min-h-8 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300"
                    >
                      Open {c.ticker}
                    </button>
                  )}
                </details>
              ))}
            </div>
          )}
          <p className="mt-2 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
            <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5">{result.basis}</span>
            {result.verification && !result.verification.passed && (
              <span
                className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 font-semibold text-amber-200"
                title={result.verification.unverified_claims.map((c) => `${c.claim} (${c.reason})`).join("; ")}
              >
                Unverified · {result.verification.unverified_claims.length} claim
                {result.verification.unverified_claims.length === 1 ? "" : "s"}
              </span>
            )}
            {result.provider && <span>{result.provider}</span>}
            {result.latencyMs !== undefined && <span className="money">{result.latencyMs} ms</span>}
          </p>
        </div>
      )}
    </section>
  );
}

function PortfolioAnswerText({ text, onOpen }: { text: string; onOpen: (ticker: string) => void }) {
  const parts = text.split(/(\[[A-Z0-9&-]+\s*[·•]\s*Page\s*\d+\]|\[Portfolio\s*[·•]\s*deterministic\])/gi);
  return (
    <>
      {parts.map((part, i) => {
        const co = part.match(/^\[([A-Z0-9&-]+)\s*[·•]\s*Page\s*(\d+)\]$/i);
        if (co) {
          return (
            <button
              key={i}
              type="button"
              onClick={() => onOpen(co[1].toUpperCase())}
              className="mx-0.5 inline-flex items-center rounded-md border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 align-baseline text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-400/20"
            >
              {co[1]} · Page {co[2]}
            </button>
          );
        }
        if (/^\[Portfolio\s*[·•]\s*deterministic\]$/i.test(part)) {
          return (
            <span
              key={i}
              className="mx-0.5 inline-flex items-center rounded-md border border-white/15 bg-white/5 px-1.5 py-0.5 align-baseline text-[11px] text-slate-300"
            >
              Portfolio · deterministic
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

function SectorCard({ risk, colorFor }: { risk: RiskReport; colorFor: (s: string) => string }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
        <h2 className="text-sm font-semibold text-slate-100">Sector concentration</h2>
        <span className="money text-[11px] text-slate-500">
          {risk.sectors.length} sectors · HHI {risk.concentration.hhi.toFixed(3)} · ETFs excluded
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
        Sector % is a share of <strong className="text-slate-300">equity only</strong>. Stress ₹ loss is a share of{" "}
        <strong className="text-slate-300">total</strong> portfolio value (equity{" "}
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
                <span className="money shrink-0 text-xs text-slate-300">{s.weightOfEquityPct.toFixed(2)}%</span>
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
            <li key={`${f.code}-${f.message}`} className="flex gap-2 text-[11px] leading-relaxed text-slate-400">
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
  );
}

function SurveillanceCard({ surveillance }: { surveillance?: RiskReport["surveillance"] }) {
  if (!surveillance || surveillance.rows.length === 0) return null;
  return (
    <section className="rounded-2xl border border-amber-400/25 bg-amber-400/[0.05] p-4 sm:p-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
        <h2 className="text-sm font-semibold text-amber-100">
          Surveillance &amp; trade-to-trade exposure
        </h2>
        <span className="money text-[11px] text-amber-200/80">
          {money.format(surveillance.totalInr)} · {surveillance.totalPct.toFixed(2)}% of total value
        </span>
      </div>
      <p className="mt-1 text-[11px] leading-relaxed text-amber-200/70">
        Resolved from the exchange instrument master. ASM/GSM names carry additional surveillance;
        T2T series settle trade-to-trade with no intraday netting.
      </p>
      <ul className="mt-3 divide-y divide-amber-400/10">
        {surveillance.rows.map((row) => (
          <li key={`${row.isin}-${row.symbol}`} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
            <div className="min-w-0">
              <span className="font-medium text-slate-100">{row.symbol}</span>{" "}
              <span className="text-[11px] text-amber-200/80">{row.category}</span>
              <p className="text-[10px] text-slate-500">
                {row.isin} · {row.reason}
              </p>
            </div>
            <span className="money shrink-0 text-[11px] text-slate-300">
              {money.format(row.currentValue)} · {row.weightPct.toFixed(2)}%
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10px] text-amber-200/60">
        ASM/GSM {money.format(surveillance.asmInr)} ({surveillance.asmPct.toFixed(2)}%) · T2T{" "}
        {money.format(surveillance.t2tInr)} ({surveillance.t2tPct.toFixed(2)}%)
      </p>
    </section>
  );
}

function Kpi({ label, children }: { label: string; children: React.ReactNode }) {  return (
    <div className="min-w-0 rounded-2xl border border-white/10 bg-[#121821] p-4">
      <p className="break-words text-[10px] font-medium uppercase tracking-wide text-slate-500 sm:text-[11px]">
        {label}
      </p>
      <div className="mt-2 min-w-0">{children}</div>
    </div>
  );
}

function Badge({
  tone: badgeTone,
  children,
}: {
  tone: "indexed" | "etf" | "unindexed" | "scan";
  children: React.ReactNode;
}) {
  const cls =
    badgeTone === "indexed"
      ? "bg-emerald-400/10 text-emerald-300"
      : badgeTone === "etf"
        ? "bg-sky-400/10 text-sky-300"
        : badgeTone === "scan"
          ? "bg-white/10 text-slate-300"
          : "bg-amber-400/10 text-amber-300";
  return (
    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ${cls}`}>
      {children}
    </span>
  );
}

/* --------------------------------------------------------------- drawer */

function DeepDive({ ticker, onClose }: { ticker: string; onClose: () => void }) {
  const [brief, setBrief] = useState<StockBrief | null>(null);
  const [fallback, setFallback] = useState<{
    fundamentals?: Fundamentals | null;
    announcements?: Announcement[];
    message?: string;
  } | null>(null);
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
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setFallback(null);
    setBrief(null);
    (async () => {
      try {
        const res = await fetch("/api/stock-brief", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ticker }),
        });
        const json = (await res.json()) as StockBrief & ApiError & {
          fundamentals?: Fundamentals | null;
          announcements?: Announcement[];
          warnings?: string[];
        };
        if (cancelled) return;
        if (!res.ok) {
          if (json.fundamentals || json.announcements) {
            setFallback({
              fundamentals: json.fundamentals,
              announcements: json.announcements,
              message: json.message ?? json.error ?? "No verified brief is available for this filing.",
            });
            return;
          }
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

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={`${ticker} deep dive`}>
      <button
        aria-label="Close deep dive"
        onClick={onClose}
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
      />
      <div className="relative flex h-full w-full min-w-0 flex-col overflow-y-auto border-l border-white/10 bg-[#0B0F14] shadow-2xl sm:max-w-2xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-white/10 bg-[#0B0F14]/95 px-4 py-3 backdrop-blur sm:px-5">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-100">
              {brief ? brief.document.company : ticker}
              {brief && <span className="ml-2 font-normal text-slate-500">{brief.document.quarter}</span>}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">Deep dive · fundamentals, tone, quotes and filings</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {provider && (
              <span className="hidden rounded-full border border-white/10 bg-white/5 px-2 py-1 text-[10px] text-slate-400 sm:block">
                {provider}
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

        <div className="min-w-0 px-4 py-4 sm:px-5">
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
                Retry
              </button>
            </div>
          )}

          {fallback && !loading && (
            <div className="space-y-4">
              <div className="rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3 py-3">
                <p className="text-xs font-semibold text-amber-300">No quote-verified brief</p>
                <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-400">{fallback.message}</p>
              </div>
              {fallback.fundamentals && <FundamentalsBlock fundamentals={fallback.fundamentals} />}
              {fallback.announcements && fallback.announcements.length > 0 && (
                <FilingsTimeline announcements={fallback.announcements} />
              )}
            </div>
          )}

          {brief && (
            <div className="space-y-5">
              {brief.document.sourceUrl && (
                <a
                  href={brief.document.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block break-words text-[11px] text-emerald-400 underline-offset-2 hover:underline"
                >
                  Source: {brief.document.title} · {brief.document.pages} pages
                </a>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                    brief.tone.label === "Constructive"
                      ? "bg-emerald-400/10 text-emerald-300"
                      : brief.tone.label === "Cautious"
                        ? "bg-rose-400/10 text-rose-300"
                        : "bg-white/5 text-slate-300"
                  }`}
                >
                  {brief.tone.label}
                </span>
                <span className="min-w-0 break-words text-[11px] leading-relaxed text-slate-400">
                  {brief.tone.summary}
                </span>
              </div>

              {brief.fundamentals && <FundamentalsBlock fundamentals={brief.fundamentals} />}

              <GuidanceBlock growth={brief.growth} risk={brief.risk} />

              <div className="grid gap-3 lg:grid-cols-2">
                <CategorisedColumn
                  title="Good news"
                  tone="good"
                  run={brief.growth}
                  empty="No concrete positive development passed verification."
                />
                <CategorisedColumn
                  title="Red flags"
                  tone="bad"
                  run={brief.risk}
                  empty="No concrete pressure or risk passed verification."
                />
              </div>

              <p className="text-[11px] leading-relaxed text-slate-500">
                <span className="money">{brief.totals.verified}</span> quote
                {brief.totals.verified === 1 ? "" : "s"} verified character-for-character ·{" "}
                <span className="money">{brief.totals.dropped}</span> rejected by the verifier ·{" "}
                {brief.totals.replaced > 0 && (
                  <>
                    <span className="money">{brief.totals.replaced}</span> draft
                    {brief.totals.replaced === 1 ? "" : "s"} replaced on strict retry ·{" "}
                  </>
                )}
                <span className="money">{brief.totals.pageMismatches}</span> page mismatch
                {brief.totals.pageMismatches === 1 ? "" : "es"} corrected. No quote, no bullet.
              </p>

              {brief.announcements && brief.announcements.length > 0 && (
                <FilingsTimeline announcements={brief.announcements} />
              )}

              <div className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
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
                  </div>
                )}

                {ask && !asking && (
                  <div
                    className={`mt-3 rounded-xl border px-3 py-3 text-sm ${
                      ask.status === "refused"
                        ? "border-amber-400/30 bg-amber-400/10 text-amber-100"
                        : ask.status === "insufficient" ||
                            ask.status === "not_indexed" ||
                            ask.status === "error" ||
                            ask.status === "degraded"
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
                    {ask.status === "degraded" && (
                      <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
                        Model chain unavailable · no answer invented
                      </p>
                    )}
                    <p className="break-words leading-relaxed">
                      <AnswerWithPagePills text={ask.answer} onPage={setActivePage} />
                    </p>

                    {ask.verification && !ask.verification.passed && (
                      <div className="mt-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-200">
                        <p className="font-semibold">Unverified — check source filing</p>
                        <p className="mt-0.5 text-amber-200/80">
                          {ask.verification.unverified_claims
                            .slice(0, 3)
                            .map((c) => `${c.claim} (${c.reason.replaceAll("_", " ")})`)
                            .join(" · ")}
                          {ask.verification.unverified_claims.length > 3
                            ? ` · +${ask.verification.unverified_claims.length - 3} more`
                            : ""}
                        </p>
                      </div>
                    )}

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

              <Feedback ticker={ticker} quarter={brief.document.quarter} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------ drawer sections */

function FundamentalsBlock({ fundamentals }: { fundamentals: Fundamentals }) {
  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs font-semibold text-slate-200">Fundamentals</p>
        <span className="text-[10px] text-slate-500">
          Screener.in · latest reported {fundamentals.asOf}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MiniStat label="P/E" value={fundamentals.pe !== null ? `${fundamentals.pe.toFixed(1)}x` : "—"} />
        <MiniStat label="ROE" value={fundamentals.roe !== null ? `${fundamentals.roe.toFixed(1)}%` : "—"} />
        <MiniStat
          label="Debt / equity"
          value={fundamentals.debtToEquity !== null ? fundamentals.debtToEquity.toFixed(2) : "—"}
        />
        <MiniStat
          label="Market cap"
          value={fundamentals.marketCapCr !== null ? `₹${fundamentals.marketCapCr.toLocaleString("en-IN")} Cr` : "—"}
        />
      </div>

      {fundamentals.quarters.length > 0 && (
        <div className="mt-4">
          <p className="text-[11px] font-medium text-slate-400">Last four quarters</p>
          <div className="mt-2 space-y-1">
            {fundamentals.quarters.map((q) => (
              <div
                key={q.label}
                className="grid grid-cols-[1fr_1fr_1fr] items-baseline gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-[11px]"
              >
                <span className="truncate text-slate-400">{q.label}</span>
                <span className="money text-right text-slate-300">
                  {q.salesCr !== null ? `₹${q.salesCr.toLocaleString("en-IN")} Cr` : "—"}
                </span>
                <span className="money text-right text-slate-400">
                  {q.opmPct !== null ? `OPM ${q.opmPct}%` : "OPM —"}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-1 text-[10px] text-slate-500">Sales in ₹ crore; OPM is the reported operating margin.</p>
        </div>
      )}

      {fundamentals.promoter && (
        <div className="mt-4 rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-[11px] font-medium text-slate-300">Promoter holding</p>
            <span className="money text-[11px] text-slate-200">
              {fundamentals.promoter.latestPct.toFixed(2)}%
              {fundamentals.promoter.changeBps !== null && fundamentals.promoter.changeBps !== 0 ? (
                <span className={fundamentals.promoter.changeBps > 0 ? "text-emerald-400" : "text-rose-400"}>
                  {" "}
                  ({fundamentals.promoter.changeBps > 0 ? "+" : ""}
                  {fundamentals.promoter.changeBps} bps / 4Q)
                </span>
              ) : null}
            </span>
          </div>
          <p className="mt-1 break-words text-[10px] text-slate-500">
            {fundamentals.promoter.fourQ.map((p) => `${p.label} ${p.pct.toFixed(2)}%`).join(" · ")} ·{" "}
            {fundamentals.promoter.pledgePct === null
              ? "no pledge row reported"
              : fundamentals.promoter.pledgePct > 0
                ? `${fundamentals.promoter.pledgePct.toFixed(2)}% pledged`
                : "zero pledged"}
          </p>
        </div>
      )}
    </section>
  );
}

function GuidanceBlock({ growth, risk }: { growth: AgentRun; risk: AgentRun }) {
  const g = growth.guidance ?? risk.guidance;
  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <p className="text-xs font-semibold text-slate-200">Management guidance</p>
      {g ? (
        <>
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-300">{g.text}</p>
          <details className="mt-2 text-[11px]">
            <summary className="cursor-pointer text-emerald-400">[Page {g.pageNumber}] verified quote</summary>
            <blockquote className="mt-1 break-words border-l-2 border-emerald-400/30 pl-2 italic leading-relaxed text-slate-500">
              “{g.quote}”
            </blockquote>
          </details>
        </>
      ) : (
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          No explicit forward-looking outlook passed verbatim verification this quarter. Historical results are not
          relabelled as guidance.
        </p>
      )}
    </section>
  );
}

function CategorisedColumn({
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
  const groups = useMemo(() => {
    const map = new Map<string, VerifiedBullet[]>();
    for (const b of run.bullets) {
      const key = b.category || "Other";
      const list = map.get(key) ?? [];
      list.push(b);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [run.bullets]);

  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-[#0F1520] p-4">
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
        <div className="space-y-3">
          {groups.map(([category, bullets]) => (
            <div key={category} className="min-w-0">
              <p className="mb-1.5 inline-flex rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-400">
                {category}
              </p>
              <ul className="space-y-2">
                {bullets.map((b, i) => (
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
            </div>
          ))}
        </div>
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

function FilingsTimeline({ announcements }: { announcements: Announcement[] }) {
  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <p className="text-xs font-semibold text-slate-200">Recent material filings</p>
      <ul className="mt-2 space-y-2">
        {announcements.slice(0, 3).map((a, i) => (
          <li key={`${a.headline}-${i}`} className="min-w-0 rounded-lg bg-white/[0.03] px-3 py-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wide text-slate-500">{dateLabel(a.date)}</span>
              {a.pdfUrl && (
                <a
                  href={a.pdfUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-[10px] font-medium text-emerald-400 hover:underline"
                >
                  PDF
                </a>
              )}
            </div>
            <p className="mt-0.5 break-words text-[11px] leading-relaxed text-slate-300">{a.headline}</p>
            {a.summary && (
              <p className="mt-0.5 break-words text-[10px] leading-relaxed text-slate-500">{a.summary}</p>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[10px] text-slate-500">
        Routine filings (newspaper publication, ESOP allotments, compliance certificates) are filtered out.
      </p>
    </section>
  );
}

function Feedback({ ticker, quarter }: { ticker: string; quarter: string }) {
  const [helpful, setHelpful] = useState<boolean | null>(null);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(value: boolean) {
    setHelpful(value);
    setSending(true);
    setError(null);
    try {
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticker, quarter, helpful: value, note: note.trim() || undefined }),
      });
      if (!res.ok) throw new Error("Feedback could not be stored.");
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Feedback could not be stored.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="rounded-xl border border-white/10 bg-[#0F1520] p-4">
      <p className="text-xs font-semibold text-slate-200">Was this brief useful?</p>
      {sent ? (
        <p className="mt-1 text-[11px] text-emerald-400">Thanks — feedback stored.</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              onClick={() => void send(true)}
              disabled={sending}
              className="min-h-9 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-400/20 disabled:opacity-50"
            >
              Helpful
            </button>
            <button
              onClick={() => void send(false)}
              disabled={sending}
              className="min-h-9 rounded-lg border border-rose-400/30 bg-rose-400/10 px-3 py-1.5 text-[11px] font-medium text-rose-300 transition hover:bg-rose-400/20 disabled:opacity-50"
            >
              Not helpful
            </button>
          </div>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="Optional note"
            className="mt-2 w-full min-w-0 rounded-lg border border-white/10 bg-[#0B0F14] px-2.5 py-2 text-[11px] text-slate-200 outline-none focus:border-emerald-400/60"
          />
          {helpful !== null && !sending && error && <p className="mt-1 text-[10px] text-rose-300">{error}</p>}
        </>
      )}
    </section>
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
    <div className="space-y-3" aria-label="Loading brief">
      <div className="h-20 animate-pulse rounded-xl bg-white/5" />
      <div className="h-28 animate-pulse rounded-xl bg-white/5" />
      <div className="grid gap-3 lg:grid-cols-2">
        {[0, 1].map((col) => (
          <div key={col} className="h-40 animate-pulse rounded-xl bg-white/5" />
        ))}
      </div>
    </div>
  );
}
