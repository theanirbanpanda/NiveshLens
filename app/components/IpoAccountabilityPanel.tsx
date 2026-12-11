"use client";

import type { AuditStatus, PromiseRecord } from "@/lib/promiseLedger";
import type { LockinSummary } from "@/lib/reg32Lockin";
import { MiniBar, MiniStat, money } from "./ui";

/**
 * IPO accountability panel: lock-in overhang, SEBI Reg-32 proceeds
 * reconciliation and the promise-vs-delivery ledger. Records come from
 * `ipo_lockins`, `ipo_proceeds_utilization` and `management_promises`; an empty
 * table renders its stored empty state, never a placeholder number.
 */

export interface UtilRow {
  isin: string;
  fiscalPeriod: string;
  sourceDocId: string;
  objectName: string;
  originalAllocationCr: number | null;
  revisedAllocationCr: number | null;
  utilizedCumulativeCr: number | null;
  unutilizedCr: number | null;
  deviationFlag: boolean;
  monitoringAgencyRemarks: string | null;
}

export interface UtilizationCheckView {
  isin: string;
  fiscalPeriod: string;
  sourceDocId: string;
  totals: {
    originalCr: number;
    revisedCr: number;
    utilizedCr: number;
    unutilizedCr: number;
    unutilizedPct: number | null;
  };
  reconciledRows: number;
  checkedRows: number;
  allReconciled: boolean;
  tolerancePct: number;
}

export interface IpoAccountabilityResponse {
  asOf: string;
  overhang: LockinSummary;
  utilization: UtilRow[];
  utilizationChecks: UtilizationCheckView[];
  sessionsByIsin: Record<string, number>;
  emptyStates: { lockins: string | null; utilization: string | null };
}

export interface PromiseGroup {
  symbol: string;
  isin: string;
  promises: PromiseRecord[];
  counts: Record<AuditStatus, number>;
  hardCount: number;
  softCount: number;
  trackingLabel: string | null;
}

export interface PromiseLedgerResponse {
  groups: PromiseGroup[];
  totals: {
    promises: number;
    hard: number;
    soft: number;
    pending: number;
    delivered: number;
    missed: number;
    slipped: number;
    revisedDown: number;
    quietlyDropped: number;
    audited: number;
    deliveryRatePct: number | null;
  };
  labels: Record<AuditStatus, string>;
  emptyState: string | null;
}

const AUDIT_TONE: Record<AuditStatus, string> = {
  delivered: "bg-emerald-400/10 text-emerald-300 border-emerald-400/30",
  missed: "bg-rose-400/10 text-rose-300 border-rose-400/30",
  timeline_slipped: "bg-amber-400/10 text-amber-300 border-amber-400/30",
  revised_down: "bg-amber-400/10 text-amber-200 border-amber-400/30",
  quietly_dropped: "bg-rose-400/10 text-rose-200 border-rose-400/30",
  pending: "bg-white/5 text-slate-300 border-white/10",
};

function cr(n: number | null): string {
  return n === null ? "—" : `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })} Cr`;
}

function shares(n: number | null): string {
  return n === null ? "—" : n.toLocaleString("en-IN");
}

export function IpoAccountabilityPanel({ data, ledger, loading }: { data: IpoAccountabilityResponse | null; ledger: PromiseLedgerResponse | null; loading: boolean }) {
  if (!data || !ledger) {
    return (
      <p className="text-[11px] leading-relaxed text-slate-500">
        {loading ? "Loading lock-in, Reg-32 and promise records…" : "No IPO accountability records are stored for these holdings."}
      </p>
    );
  }
  const overhang = data.overhang;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MiniStat label="Unlocking 30d" value={overhang.upcoming30.count > 0 ? money.format(overhang.upcoming30.valueInr) : "—"} />
        <MiniStat label="Unlocking 90d" value={overhang.upcoming90.count > 0 ? money.format(overhang.upcoming90.valueInr) : "—"} />
        <MiniStat label="Max overhang" value={overhang.maxOverhangTradingDays === null ? "—" : `${overhang.maxOverhangTradingDays.toFixed(1)}d`} />
        <MiniStat label="Audited promises" value={`${ledger.totals.audited}/${ledger.totals.promises}`} />
      </div>

      <div className="min-w-0">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">IPO lock-in strip</h3>
        {overhang.events.length === 0 ? (
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">{data.emptyStates.lockins}</p>
        ) : (
          <div className="mt-2 space-y-2">
            {overhang.events.slice(0, 8).map((e) => (
              <div key={`${e.isin}-${e.unlockDate}-${e.unlockType}`} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300">
                    {e.unlockDate} · {e.unlockType.replaceAll("_", " ")}
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] ${
                    e.status === "upcoming" ? "border-amber-400/30 bg-amber-400/10 text-amber-200" : "border-white/10 bg-white/5 text-slate-400"
                  }`}>
                    {e.status === "upcoming" ? `${e.daysUntil}d to go` : "elapsed"}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2 text-[10px] text-slate-500">
                  <span className="money">{shares(e.unlockingShares)} sh · {e.equityPct?.toFixed(3) ?? "—"}% of equity</span>
                  <span className="money">{e.unlockValueInr === null ? "value —" : money.format(e.unlockValueInr)}</span>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                  <span className={`rounded-full border px-2 py-0.5 ${
                    e.dateSource === "exchange_notice"
                      ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                      : "border-amber-400/30 bg-amber-400/10 text-amber-200"
                  }`}>
                    {e.dateSource === "exchange_notice" ? "Exchange notice" : "SEBI T+3 estimate"}
                  </span>
                  <span className="text-slate-500">
                    Overhang {e.overhangTradingDays === null ? "—" : `${e.overhangTradingDays.toFixed(2)} trading days`} · ADV {e.adv20d === null ? "not stored" : shares(Math.round(e.adv20d))}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="min-w-0">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">SEBI Reg-32 proceeds</h3>
        {data.utilization.length === 0 ? (
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">{data.emptyStates.utilization}</p>
        ) : (
          <div className="mt-2 space-y-2">
            {data.utilizationChecks?.map((check) => {
              const utilizedPct =
                check.totals.originalCr > 0 ? (check.totals.utilizedCr / check.totals.originalCr) * 100 : null;
              return (
                <div
                  key={`${check.isin}-${check.fiscalPeriod}-${check.sourceDocId}`}
                  className={`min-w-0 rounded-xl border px-3 py-2 ${
                    check.allReconciled
                      ? "border-emerald-400/20 bg-emerald-400/[0.04]"
                      : "border-rose-400/30 bg-rose-400/[0.06]"
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                      Annex A reconciliation · {check.fiscalPeriod}
                    </span>
                    <span
                      className={`money text-[10px] font-semibold ${
                        check.allReconciled ? "text-emerald-300" : "text-rose-300"
                      }`}
                    >
                      {check.reconciledRows}/{check.checkedRows} rows @ ±{check.tolerancePct}%
                    </span>
                  </div>
                  <p className="money mt-1 break-words text-[10px] leading-relaxed text-slate-400">
                    ₹{check.totals.originalCr.toLocaleString("en-IN")} Cr raised → ₹
                    {check.totals.utilizedCr.toLocaleString("en-IN")} Cr utilised
                    {utilizedPct === null ? "" : ` (${utilizedPct.toFixed(2)}%)`} · ₹
                    {check.totals.unutilizedCr.toLocaleString("en-IN")} Cr idle
                    {check.totals.unutilizedPct === null ? "" : ` (${check.totals.unutilizedPct.toFixed(2)}%)`}
                  </p>
                </div>
              );
            })}
            {data.utilization.map((row, i) => {
              const revised = row.revisedAllocationCr ?? row.originalAllocationCr ?? 0;
              const used = row.utilizedCumulativeCr ?? 0;
              const idle = row.unutilizedCr ?? 0;
              const max = Math.max(revised, used + idle, 1);
              return (
                <div key={`${row.isin}-${row.objectName}-${i}`} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="min-w-0 break-words text-[11px] text-slate-300">{row.objectName}</span>
                    <span className="money shrink-0 text-[10px] text-slate-500">{row.fiscalPeriod}</span>
                  </div>
                  <div className="mt-1.5 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="w-10 shrink-0 text-[9px] uppercase text-slate-500">Used</span>
                      <div className="min-w-0 flex-1"><MiniBar value={used} max={max} /></div>
                      <span className="money w-20 shrink-0 text-right text-[9px] text-emerald-300">{cr(used)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="w-10 shrink-0 text-[9px] uppercase text-slate-500">Idle</span>
                      <div className="min-w-0 flex-1"><MiniBar value={idle} max={max} tone="amber" /></div>
                      <span className="money w-20 shrink-0 text-right text-[9px] text-amber-300">{cr(idle)}</span>
                    </div>
                  </div>
                  <p className="mt-1 break-words text-[10px] text-slate-500">
                    {cr(revised)} revised · {row.deviationFlag ? "deviation flagged" : "no deviation"} · {row.sourceDocId}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Promise vs delivery ledger</h3>
          <span className="text-[10px] text-slate-500">
            {ledger.totals.hard} hard · {ledger.totals.soft} soft · {ledger.totals.deliveryRatePct === null ? "—" : `${ledger.totals.deliveryRatePct}% delivered`}
          </span>
        </div>
        {ledger.groups.every((g) => g.promises.length === 0) ? (
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">{ledger.emptyState}</p>
        ) : (
          <div className="mt-2 space-y-3">
            {ledger.groups.filter((g) => g.promises.length > 0).map((g) => (
              <div key={g.isin} className="min-w-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-200">{g.symbol}</span>
                  {g.trackingLabel && <span className="text-[10px] text-amber-200">{g.trackingLabel}</span>}
                </div>
                <ul className="mt-1 space-y-2">
                  {g.promises.map((p) => (
                    <li key={p.id} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="break-words text-[11px] text-slate-200">{p.targetValueOrMilestone}</p>
                          <p className="break-words text-[10px] text-slate-500">
                            {p.metric} · {p.targetPeriod ?? "no date"} · {p.commitmentType === "hard_commitment" ? "hard commitment" : "soft aspiration"}
                          </p>
                        </div>
                        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${AUDIT_TONE[p.auditStatus]}`}>
                          {ledger.labels[p.auditStatus]}
                        </span>
                      </div>
                      <details className="mt-1">
                        <summary className="cursor-pointer text-[10px] text-emerald-300/90">
                          [{p.docId} · Page {p.pageNumber}] verbatim quote
                        </summary>
                        <p className="mt-1 break-words border-l border-white/10 pl-2 text-[10px] leading-relaxed text-slate-400">
                          “{p.verbatimQuote}”
                        </p>
                      </details>
                      {p.auditEvidenceQuote && (
                        <p className="mt-1 break-words text-[10px] leading-relaxed text-slate-500">
                          Audit: “{p.auditEvidenceQuote.slice(0, 220)}…” {p.auditDeltaPct !== null && `(${p.auditDeltaPct}% vs target)`}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
