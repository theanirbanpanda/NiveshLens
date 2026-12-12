"use client";

import type { HoldingsFileMeta, RiskReport } from "@/lib/types";
import { statementDateLabel } from "../format";

/**
 * Active portfolio identity bar.
 *
 * Always the first thing in a loaded workspace, so the user can tell at a
 * glance whose file is on screen (sample vs upload), which statement it is,
 * whether totals reconcile, and what is still missing. Every value comes from
 * the parsed file or the deterministic risk report; nothing is inferred.
 */
export function IdentityBar({
  meta,
  reconciliation,
  coverage,
  missing,
  scanning,
  busy,
  onUpload,
  onLoadSample,
  onClear,
  onScanMissing,
}: {
  meta: HoldingsFileMeta;
  reconciliation: RiskReport["reconciliation"];
  coverage: { indexed: number; total: number };
  missing: string[];
  scanning: boolean;
  busy: boolean;
  onUpload: () => void;
  onLoadSample: () => void;
  onClear: () => void;
  onScanMissing: () => void;
}) {
  const isSample = meta.source === "sample";
  const broker = meta.broker === "zerodha" ? "Kite" : "Broker";
  const identity = meta.clientId
    ? `${broker} · Client ${meta.clientId}`
    : meta.fileName
      ? `File: ${meta.fileName}`
      : "Custom Portfolio";
  const asOn = statementDateLabel(meta.asOfDate);

  const reconTone =
    reconciliation.ok === false
      ? "bg-amber-400/10 text-amber-300"
      : reconciliation.ok === true
        ? "bg-emerald-400/10 text-emerald-300"
        : "bg-white/5 text-slate-400";
  const reconLabel =
    reconciliation.ok === false
      ? "Totals differ"
      : reconciliation.ok === true
        ? "Reconciled"
        : "No file summary";

  return (
    <section
      aria-label="Active portfolio"
      className="no-print rounded-2xl border border-white/10 bg-[#121821] px-3 py-2.5 sm:px-4"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${
            isSample
              ? "border border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
              : "border border-sky-400/30 bg-sky-400/10 text-sky-300"
          }`}
        >
          {isSample ? "Sample portfolio" : "Uploaded portfolio"}
        </span>

        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-slate-100">{identity}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
            {asOn && (
              <span>
                As on <span className="money text-slate-400">{asOn}</span>
              </span>
            )}
            <span aria-hidden>·</span>
            <span className="money">{meta.rowCount} holdings</span>
            <span aria-hidden>·</span>
            <span className={`rounded-full px-2 py-0.5 ${reconTone}`}>{reconLabel}</span>
            {meta.warnings.length > 0 && (
              <span
                className="rounded-full bg-amber-400/10 px-2 py-0.5 text-amber-300"
                title={meta.warnings.join("\n")}
              >
                {meta.warnings.length} warning{meta.warnings.length === 1 ? "" : "s"}
              </span>
            )}
          </p>
        </div>

        <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
          {missing.length > 0 ? (
            <button
              onClick={onScanMissing}
              disabled={scanning || busy}
              className="min-h-8 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50"
            >
              {scanning
                ? "Scanning…"
                : `${coverage.indexed}/${coverage.total} ready · Scan ${missing.length} missing`}
            </button>
          ) : (
            <span className="min-h-8 rounded-lg bg-emerald-400/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300">
              {coverage.indexed}/{coverage.total} filings ready
            </span>
          )}
          <button
            onClick={onUpload}
            disabled={busy}
            className="min-h-8 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-white/20 hover:bg-white/10 disabled:opacity-50"
          >
            Upload New File
          </button>
          {!isSample && (
            <button
              onClick={onLoadSample}
              disabled={busy}
              className="min-h-8 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300 disabled:opacity-50"
            >
              Load Sample
            </button>
          )}
          <button
            onClick={onClear}
            disabled={busy}
            className="min-h-8 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 transition hover:text-rose-300 disabled:opacity-50"
          >
            Clear
          </button>
        </div>
      </div>
    </section>
  );
}
