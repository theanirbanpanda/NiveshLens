"use client";

import type { HoldingsFileMeta, RiskReport } from "@/lib/types";
import { statementDateLabel } from "../format";

/**
 * Slim statement toolbar under the header.
 *
 * The portfolio identity itself lives in the header pill, so this row only
 * carries the statement date, holdings count and any real parse warning. There
 * is no Sample/Uploaded badge here — the header already names the portfolio.
 * The old "13/14 ready" coverage counter and the "Reconciled" badge are gone:
 * indexing is now a quiet per-row action.
 */
const BROKER_NAMES: Record<string, string> = {
  zerodha: "Zerodha",
  groww: "Groww",
  dhan: "Dhan",
  indmoney: "INDmoney",
  upstox: "Upstox",
  angelone: "Angel One",
  generic: "Broker file",
};

export function IdentityBar({
  meta,
  reconciliation,
  warnings = meta.warnings,
  busy,
  onLoadSample,
  onClear,
}: {
  meta: HoldingsFileMeta;
  reconciliation: RiskReport["reconciliation"];
  warnings?: string[];
  busy: boolean;
  onLoadSample: () => void;
  onClear: () => void;
}) {
  const isSample = meta.source === "sample";
  const asOn = statementDateLabel(meta.asOfDate);
  const totalsDiffer = reconciliation.ok === false;

  return (
    <section aria-label="Statement details" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
      <span className="text-sub">
        {BROKER_NAMES[meta.broker] ?? "Broker file"} {meta.format.toUpperCase()}
        {asOn ? (
          <>
            {" "}· as on <span className="money font-medium text-main">{asOn}</span>
          </>
        ) : null}
      </span>
      <span className="text-dim" aria-hidden>
        ·
      </span>
      <span className="money text-sub">{meta.rowCount} holdings</span>

      {totalsDiffer && (
        <span className="tint-amber rounded-full px-2 py-0.5 text-[10px] font-medium" title="Totals printed in the file do not match the row sum">
          Totals differ from file summary
        </span>
      )}

      {warnings.length > 0 && (
        <span
          className="tint-amber rounded-full px-2 py-0.5 text-[10px] font-medium"
          title={warnings.join("\n")}
        >
          {warnings.length} parse warning{warnings.length === 1 ? "" : "s"}
        </span>
      )}

      <div className="ml-auto flex items-center gap-1">
        {!isSample && (
          <button onClick={onLoadSample} disabled={busy} className="btn-ghost rounded-lg px-2.5 py-1.5 text-[11px] font-medium disabled:opacity-50">
            Load sample
          </button>
        )}
        <button onClick={onClear} disabled={busy} className="rounded-lg px-2.5 py-1.5 text-[11px] font-medium text-dim transition hover:text-[var(--rose-text)] disabled:opacity-50">
          Clear
        </button>
      </div>
    </section>
  );
}
