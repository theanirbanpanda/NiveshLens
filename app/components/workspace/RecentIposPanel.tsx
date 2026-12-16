"use client";

import type { IpoAccountabilityResponse, UtilizationCheckView } from "@/lib/uiTypes";
import { compactInr } from "../format";
import { MiniBar } from "../ui";

function shares(n: number | null): string {
  return n === null ? "—" : n.toLocaleString("en-IN");
}

function cr(n: number | null): string {
  return n === null ? "—" : `₹${n.toLocaleString("en-IN")} Cr`;
}

function reg32Label(sourceDocId: string): string {
  const file = sourceDocId.split(":").pop() ?? sourceDocId;
  const stem = file.replace(/\.pdf$/i, "").trim();
  const parts = stem.split("_").filter(Boolean);
  const human = (parts.length > 1 ? parts.slice(1) : parts)
    .map((part) =>
      part
        .replace(/([A-Z]{2,})([A-Z][a-z])/g, "$1 $2")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/([A-Za-z])(\d{4})/g, "$1 $2")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter(Boolean);
  return human.length > 0 ? human.join(" · ") : sourceDocId;
}

function Stat({ label, value, caption }: { label: string; value: string; caption?: string }) {
  return (
    <div className="min-w-0 rounded-xl surface-subtle px-3 py-2">
      <p className="text-[10px] font-medium uppercase tracking-wide text-dim">{label}</p>
      <p className="money mt-0.5 break-words text-[13px] font-semibold text-main">{value}</p>
      {caption && <p className="mt-0.5 break-words text-[10px] leading-snug text-dim">{caption}</p>}
    </div>
  );
}

/**
 * Recent IPOs, shown only when the portfolio actually holds a company with a
 * stored lock-in schedule or a Reg-32 monitoring report. Headline numbers carry
 * a plain-English caption so "Max overhang 102.4d" cannot be read as a price
 * target or a forecast.
 */
export function RecentIposPanel({ data }: { data: IpoAccountabilityResponse }) {
  const overhang = data.overhang;
  const upcoming = overhang.events.filter((e) => e.status === "upcoming");
  const elapsed = overhang.events.filter((e) => e.status === "elapsed");
  const tickerFor = (isin: string) => data.symbolByIsin?.[isin] || isin;

  // Latest Reg-32 report per company, so idle cash is not summed twice across
  // fiscal periods.
  const latest = new Map<string, UtilizationCheckView>();
  for (const check of data.utilizationChecks) {
    if (!latest.has(check.isin)) latest.set(check.isin, check);
  }
  const idleCr = [...latest.values()].reduce((s, c) => s + c.totals.unutilizedCr, 0);
  const latestRows = [...latest.values()];

  return (
    <section className="surface-card min-w-0 rounded-2xl p-5" aria-label="Recent IPOs in your portfolio">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-main">Recent IPOs in Your Portfolio</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-sub">
            Lock-in schedules from exchange notices and proceeds checks from SEBI Reg-32 monitoring reports.
          </p>
        </div>
        {overhang.estimatedEvents > 0 && (
          <span className="shrink-0 text-[10px] text-dim">
            {overhang.estimatedEvents} date{overhang.estimatedEvents === 1 ? "" : "s"} estimated from SEBI T+3
          </span>
        )}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat
          label="Unlocking 30d"
          value={overhang.upcoming30.count > 0 ? compactInr(overhang.upcoming30.valueInr) : "—"}
        />
        <Stat
          label="Unlocking 90d"
          value={overhang.upcoming90.count > 0 ? compactInr(overhang.upcoming90.valueInr) : "—"}
        />
        <Stat
          label="Max overhang"
          value={
            overhang.maxOverhangTradingDays === null
              ? "—"
              : `${overhang.maxOverhangTradingDays.toFixed(1)}d`
          }
          caption="Days of normal trading volume"
        />
        <Stat
          label="Idle IPO cash"
          value={idleCr > 0 ? cr(idleCr) : "—"}
          caption={idleCr > 0 ? "Unspent IPO cash awaiting deployment" : "No unspent proceeds in the latest report"}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">Lock-in schedule</h3>
          {upcoming.length === 0 ? (
            <p className="mt-1 text-[11px] leading-relaxed text-dim">
              {data.emptyStates.lockins ?? "No upcoming lock-in expiry is stored for these holdings."}
            </p>
          ) : (
            <div className="mt-2 space-y-2">
              {upcoming.slice(0, 6).map((e) => (
                <div key={`${e.isin}-${e.unlockDate}-${e.unlockType}`} className="min-w-0 rounded-xl surface-subtle px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-words text-[11px] text-sub">
                      <span className="font-medium text-main">{tickerFor(e.isin)}</span> · {e.unlockDate} ·{" "}
                      {e.unlockType.replaceAll("_", " ")}
                    </span>
                    <span className="shrink-0 rounded-full border border-[var(--amber-edge)] bg-[var(--amber-bg)] px-2 py-0.5 text-[10px] text-[var(--amber-text)]">
                      {e.daysUntil}d to go
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-baseline justify-between gap-2 text-[10px] text-dim">
                    <span className="money">
                      {shares(e.unlockingShares)} sh · {e.equityPct?.toFixed(3) ?? "—"}% of equity
                    </span>
                    <span className="money">
                      {e.overhangTradingDays === null ? "overhang —" : `${e.overhangTradingDays.toFixed(2)} trading days`}
                    </span>
                  </div>
                </div>
              ))}
              {upcoming.length > 6 && (
                <details className="min-w-0 rounded-xl surface-subtle">
                  <summary className="cursor-pointer list-none px-3 py-2 text-[10px] text-dim">
                    {upcoming.length - 6} more upcoming lock-in{upcoming.length - 6 === 1 ? "" : "s"}
                  </summary>
                  <div className="space-y-2 border-t border-[var(--border-hairline)] p-2">
                    {upcoming.slice(6).map((e) => (
                      <div key={`${e.isin}-${e.unlockDate}-${e.unlockType}-more`} className="rounded-lg px-2 py-1.5 text-[10px] text-sub">
                        <span className="font-medium text-main">{tickerFor(e.isin)}</span> · {e.unlockDate} ·{" "}
                        {e.unlockType.replaceAll("_", " ")} · {e.daysUntil}d
                      </div>
                    ))}
                  </div>
                </details>
              )}
              {elapsed.length > 0 && (
                <details className="min-w-0 rounded-xl surface-subtle">
                  <summary className="cursor-pointer list-none px-3 py-2 text-[10px] text-dim">
                    {elapsed.length} elapsed lock-in{elapsed.length === 1 ? "" : "s"}
                  </summary>
                  <div className="space-y-1 border-t border-[var(--border-hairline)] p-2">
                    {elapsed.map((e) => (
                      <div key={`${e.isin}-${e.unlockDate}-${e.unlockType}-elapsed`} className="px-2 py-1 text-[10px] text-sub">
                        <span className="font-medium text-main">{tickerFor(e.isin)}</span> · {e.unlockDate} ·{" "}
                        {e.unlockType.replaceAll("_", " ")}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}
        </div>

        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">IPO proceeds</h3>
          {latestRows.length === 0 ? (
            <p className="mt-1 text-[11px] leading-relaxed text-dim">
              {data.emptyStates.utilization ?? "No Reg-32 monitoring report is indexed for these holdings."}
            </p>
          ) : (
            <div className="mt-2 space-y-2">
              {latestRows.map((check) => {
                const utilizedPct =
                  check.totals.originalCr > 0 ? (check.totals.utilizedCr / check.totals.originalCr) * 100 : null;
                return (
                  <div
                    key={`${check.isin}-${check.fiscalPeriod}-${check.sourceDocId}`}
                    className={`min-w-0 rounded-xl px-3 py-2 ${check.allReconciled ? "surface-subtle" : "bg-[var(--rose-bg)]"}`}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="min-w-0 break-words text-[10px] font-medium uppercase tracking-wide text-sub">
                        <span className="text-main">{tickerFor(check.isin)}</span> · {check.fiscalPeriod}
                      </span>
                      <span
                        className={`money text-[10px] font-semibold ${
                          check.allReconciled ? "text-main" : "text-[var(--rose-text)]"
                        }`}
                      >
                        {check.reconciledRows}/{check.checkedRows} rows @ ±{check.tolerancePct}%
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="w-8 shrink-0 text-[9px] uppercase text-dim">Used</span>
                        <div className="min-w-0 flex-1">
                          <MiniBar value={check.totals.utilizedCr} max={Math.max(check.totals.originalCr, 1)} />
                        </div>
                        <span className="money w-20 shrink-0 text-right text-[9px] text-sub">
                          {cr(check.totals.utilizedCr)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="w-8 shrink-0 text-[9px] uppercase text-dim">Idle</span>
                        <div className="min-w-0 flex-1">
                          <MiniBar
                            value={check.totals.unutilizedCr}
                            max={Math.max(check.totals.originalCr, 1)}
                            tone="amber"
                          />
                        </div>
                        <span className="money w-20 shrink-0 text-right text-[9px] text-[var(--amber-text)]">
                          {cr(check.totals.unutilizedCr)}
                        </span>
                      </div>
                    </div>
                    <p className="money mt-1 break-words text-[10px] leading-relaxed text-dim">
                      {cr(check.totals.originalCr)} raised
                      {utilizedPct === null ? "" : ` · ${utilizedPct.toFixed(2)}% used`} ·{" "}
                      {check.totals.unutilizedPct === null
                        ? "idle share —"
                        : `${check.totals.unutilizedPct.toFixed(2)}% idle`}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {data.utilization.length > 0 && (
        <details className="mt-3 min-w-0 rounded-xl surface-subtle">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[10px] text-dim">
            <span>Object-wise utilisation from the Reg-32 annex</span>
            <span>{data.utilization.length} rows</span>
          </summary>
          <div className="space-y-2 border-t border-[var(--border-hairline)] p-2">
            {data.utilization.map((row, i) => (
              <div key={`${row.isin}-${row.objectName}-${i}`} className="min-w-0 rounded-lg px-2 py-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="min-w-0 break-words text-[11px] text-sub">
                    <span className="font-medium text-main">{tickerFor(row.isin)}</span> · {row.objectName}
                  </span>
                  <span className="money shrink-0 text-[10px] text-dim">{row.fiscalPeriod}</span>
                </div>
                <p className="money mt-0.5 break-words text-[10px] text-dim">
                  {cr(row.utilizedCumulativeCr)} used · {cr(row.unutilizedCr)} idle ·{" "}
                  {row.deviationFlag ? "deviation flagged" : "no deviation"} · {reg32Label(row.sourceDocId)}
                </p>
              </div>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
