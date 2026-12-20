"use client";

import type {
  IpoAccountabilityResponse,
  UtilizationCheckView,
  UtilRow,
} from "@/lib/uiTypes";
import type { LockinSummary } from "@/lib/reg32Lockin";
import { compactInr, statementDateLabel } from "../format";
import { Chevron, Eyebrow, pluralize } from "./editorial";

function shares(n: number | null): string {
  return n === null ? "—" : n.toLocaleString("en-IN");
}

function cr(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN")} Cr`;
}

function pctText(n: number): string {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n);
}

function lockinLabel(type: string): string {
  if (type === "other_exchange_lockin") return "Exchange lock-in";
  if (type === "anchor_30d") return "Anchor 30-day";
  if (type === "anchor_90d") return "Anchor 90-day";
  if (type === "pre_ipo_6m") return "Pre-IPO 6-month";
  if (type === "promoter_18m") return "Promoter 18-month";
  return type.replaceAll("_", " ");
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

function shortObject(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  const lower = clean.toLowerCase();
  if (lower.includes("general corporate")) return "general corporate purposes";
  if (lower.includes("it assets") || lower.includes("cloud infrastructure")) return "IT assets and cloud";
  if (lower.includes("repayment") || lower.includes("prepayment")) return "repayment of borrowings";
  if (lower.includes("subsidiar")) return "investment in subsidiaries";
  if (lower.includes("brand") || lower.includes("marketing")) return "brand and marketing";
  if (lower.includes("working capital")) return "working capital";
  if (clean.length <= 64) return clean.charAt(0).toLowerCase() + clean.slice(1);
  const cut = clean.slice(0, 64);
  return `${cut.slice(0, Math.max(0, cut.lastIndexOf(" ")))}…`;
}

function eventTicker(data: IpoAccountabilityResponse, isin: string): string {
  return data.symbolByIsin?.[isin] || isin;
}

function LockinBlock({ data }: { data: IpoAccountabilityResponse }) {
  const overhang: LockinSummary = data.overhang;
  const events = Array.isArray(overhang.events) ? overhang.events : [];
  const upcoming = events
    .filter((e) => e.status === "upcoming")
    .slice()
    .sort((a, b) => a.daysUntil - b.daysUntil);
  const elapsed = events.filter((e) => e.status === "elapsed");
  const largestElapsed = [...elapsed].sort((a, b) => (b.equityPct ?? 0) - (a.equityPct ?? 0))[0];
  const maxOverhang =
    overhang.maxOverhangTradingDays !== null && overhang.maxOverhangTradingDays !== undefined
      ? `${overhang.maxOverhangTradingDays.toFixed(1)} trading days`
      : "—";

  return (
    <div className="mt-4 rounded-xl border border-[var(--border-hairline)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Eyebrow>Lock-in schedule</Eyebrow>
          <p className="mt-1 text-[13px] font-medium leading-snug text-main">
            {upcoming.length > 0
              ? `${upcoming.length} lock-in ${pluralize(upcoming.length, "tranche")} still ahead`
              : "No lock-in overhang ahead"}
          </p>
        </div>
        <span className="money shrink-0 text-[10px] text-dim">Max overhang {maxOverhang}</span>
      </div>

      {upcoming.length === 0 ? (
        <p className="mt-2 rounded-lg surface-subtle px-3 py-2 text-[11px] leading-relaxed text-sub">
          {events.length === 0 ? (
            data.emptyStates.lockins ?? "No lock-in expiry is stored for these holdings."
          ) : (
            <>
              <span className="font-medium text-main">No lock-in overhang ahead.</span>{" "}
              {events.length === 1
                ? "The only listed lock-in tranche has already elapsed"
                : `All ${events.length} lock-in tranches have already elapsed`}
              {largestElapsed && largestElapsed.equityPct !== null
                ? ` — the largest (${largestElapsed.equityPct.toFixed(1)}% of equity) unlocked on ${largestElapsed.unlockDate}`
                : ""}
              . Nothing unlocks in the next 90 days.
            </>
          )}
        </p>
      ) : (
        <div className="mt-2 space-y-2">
          {upcoming.slice(0, 6).map((e) => (
            <div key={`${e.isin}-${e.unlockDate}-${e.unlockType}`} className="min-w-0 rounded-xl surface-subtle px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words text-[11px] text-sub">
                  <span className="font-medium text-main">{eventTicker(data, e.isin)}</span> ·{" "}
                  {lockinLabel(e.unlockType)} · {e.unlockDate}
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
            <details className="group min-w-0 rounded-xl surface-subtle">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[10px] text-dim">
                <span>{upcoming.length - 6} more upcoming lock-in{upcoming.length - 6 === 1 ? "" : "s"}</span>
                <Chevron />
              </summary>
              <div className="space-y-2 border-t border-[var(--border-hairline)] p-2">
                {upcoming.slice(6).map((e) => (
                  <div key={`${e.isin}-${e.unlockDate}-${e.unlockType}-more`} className="rounded-lg px-2 py-1.5 text-[10px] text-sub">
                    <span className="font-medium text-main">{eventTicker(data, e.isin)}</span> · {e.unlockDate} ·{" "}
                    {lockinLabel(e.unlockType)} · {e.daysUntil}d
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {elapsed.length > 0 && (
        <details className="group mt-2 min-w-0 rounded-xl surface-subtle">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[10px] text-dim">
            <span>Show the {elapsed.length} elapsed lock-in {pluralize(elapsed.length, "tranche")}</span>
            <Chevron />
          </summary>
          <div className="space-y-1 border-t border-[var(--border-hairline)] p-2">
            {elapsed.map((e) => (
              <div key={`${e.isin}-${e.unlockDate}-${e.unlockType}-elapsed`} className="flex flex-wrap justify-between gap-2 px-2 py-1 text-[10px] text-sub">
                <span>
                  <span className="font-medium text-main">{eventTicker(data, e.isin)}</span> ·{" "}
                  {lockinLabel(e.unlockType)} · {e.unlockDate}
                </span>
                <span className="money">{e.equityPct?.toFixed(2) ?? "—"}% of equity</span>
              </div>
            ))}
          </div>
        </details>
      )}

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-[var(--border-hairline)] pt-2.5 text-[10px] text-dim">
        <span>
          Unlocking ≤30d:{" "}
          <span className="money text-sub">
            {overhang.upcoming30.count > 0
              ? `${compactInr(overhang.upcoming30.valueInr)} (${pctText(overhang.upcoming30.pctOfPortfolio)}%)`
              : "—"}
          </span>
        </span>
        <span>
          Unlocking ≤90d:{" "}
          <span className="money text-sub">
            {overhang.upcoming90.count > 0
              ? `${compactInr(overhang.upcoming90.valueInr)} (${pctText(overhang.upcoming90.pctOfPortfolio)}%)`
              : "—"}
          </span>
        </span>
        {overhang.estimatedEvents > 0 && (
          <span>
            {overhang.estimatedEvents} date{overhang.estimatedEvents === 1 ? "" : "s"} estimated from SEBI T+3
          </span>
        )}
      </div>
    </div>
  );
}

function CheckBlock({
  check,
  rows,
  ticker,
  showTicker,
}: {
  check: UtilizationCheckView;
  rows: UtilRow[];
  ticker: string;
  showTicker: boolean;
}) {
  const original = check.totals.originalCr;
  const utilized = check.totals.utilizedCr;
  const unutilized = check.totals.unutilizedCr;
  const spentPct = original > 0 ? Math.round((utilized / original) * 100) : null;
  const unspentPct =
    check.totals.unutilizedPct !== null && check.totals.unutilizedPct !== undefined
      ? check.totals.unutilizedPct
      : original > 0
        ? (unutilized / original) * 100
        : null;
  const usedWidth = original > 0 ? Math.max(0, Math.min(100, (utilized / original) * 100)) : 0;
  const idleWidth = original > 0 ? Math.max(0, Math.min(100, (unutilized / original) * 100)) : 0;
  const topUnspent = rows
    .filter((r) => r.unutilizedCr !== null && r.unutilizedCr > 0)
    .slice()
    .sort((a, b) => (b.unutilizedCr ?? 0) - (a.unutilizedCr ?? 0))
    .slice(0, 2);
  const deviations = rows.filter((r) => r.deviationFlag).length;
  const objectCount = rows.length;

  return (
    <div className={showTicker ? "mt-4 min-w-0 rounded-xl border border-[var(--border-hairline)] p-4" : "mt-4 min-w-0"}>
      {showTicker && (
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-[12px] font-semibold text-main">
            {ticker} <span className="font-normal text-dim">· {check.fiscalPeriod}</span>
          </p>
          <span
            className={`money text-[10px] font-semibold ${
              check.allReconciled ? "text-sub" : "text-[var(--rose-text)]"
            }`}
          >
            {check.reconciledRows}/{check.checkedRows} rows @ ±{check.tolerancePct}%
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-3">
        <div className="min-w-0 bg-[var(--bg-surface)] px-3.5 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-dim">Raised</p>
          <p className="money mt-1.5 break-words text-xl font-semibold leading-none tracking-tight text-main sm:text-2xl">
            {cr(original)}
          </p>
          <p className="mt-1.5 text-[10px] text-dim">Original issue size</p>
        </div>
        <div className="min-w-0 bg-[var(--bg-surface)] px-3.5 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-dim">Spent</p>
          <p className="money mt-1.5 break-words text-xl font-semibold leading-none tracking-tight text-main sm:text-2xl">
            {cr(utilized)}
          </p>
          <p className="mt-1.5 text-[10px] text-dim">
            {spentPct === null ? "Share spent —" : `${spentPct}% of the issue`}
          </p>
        </div>
        <div className="min-w-0 bg-[var(--bg-surface)] px-3.5 py-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-dim">Unspent</p>
          <p className="money mt-1.5 break-words text-xl font-semibold leading-none tracking-tight text-[var(--rose-text)] sm:text-2xl">
            {cr(unutilized)}
          </p>
          <p className="mt-1.5 text-[10px] text-dim">
            {unspentPct === null ? "Unspent share —" : `${pctText(unspentPct)}% of the issue`}
          </p>
        </div>
      </div>

      <div className="mt-3 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]" aria-hidden>
        <div className="h-full bg-[var(--emerald-strong)]" style={{ width: `${usedWidth}%` }} />
        <div className="h-full bg-[var(--rose-text)]" style={{ width: `${idleWidth}%` }} />
      </div>

      <p className="mt-3 rounded-xl surface-subtle px-3.5 py-2.5 text-[11px] leading-relaxed text-sub">
        {topUnspent.length > 0 ? (
          <>
            The largest unspent buckets are{" "}
            {topUnspent.map((r) => `${shortObject(r.objectName)} (${cr(r.unutilizedCr)})`).join(" and ")}.{" "}
          </>
        ) : objectCount > 0 ? (
          "Every reported object is fully utilised in the latest report. "
        ) : null}
        {deviations > 0
          ? `${deviations} object${deviations === 1 ? " was" : "s were"} flagged for a deviation by the monitoring agency.`
          : objectCount > 0
            ? "No deviation flag was raised by the monitoring agency."
            : "No Reg-32 monitoring report is indexed for these holdings."}
      </p>

      {objectCount > 0 ? (
        <details className="group mt-2 min-w-0 rounded-xl surface-subtle">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11px] font-medium text-sub">
            <span>
              Where the {cr(original)} went · {objectCount} {pluralize(objectCount, "object")}
            </span>
            <Chevron />
          </summary>
          <div className="space-y-2 border-t border-[var(--border-hairline)] p-2.5">
            {rows.map((row, i) => (
              <div key={`${row.isin}-${row.objectName}-${i}`} className="min-w-0 rounded-lg bg-[var(--bg-surface)] px-2.5 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="min-w-0 break-words text-[11px] text-sub">
                    <span className="font-medium text-main">{ticker}</span> · {row.objectName}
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
      ) : null}

      <p
        className={`money mt-2 text-[10px] ${
          check.allReconciled ? "text-dim" : "text-[var(--rose-text)]"
        }`}
      >
        {check.reconciledRows}/{check.checkedRows} rows reconcile at ±{check.tolerancePct}% · {check.fiscalPeriod}
        {check.allReconciled ? " · no monitoring deviation" : " · reconciliation needs a check"}
      </p>
    </div>
  );
}

/**
 * IPO accountability: proceeds actually spent vs unspent from the latest Reg-32
 * reports, plus every lock-in tranche from exchange notices. Headline numbers
 * carry a plain-English caption so an overhang multiple cannot read as a target.
 */
export function RecentIposPanel({
  data,
  holdings = [],
}: {
  data: IpoAccountabilityResponse;
  holdings?: Array<{ symbol: string; weightPct: number }>;
}) {
  const latest = new Map<string, UtilizationCheckView>();
  for (const check of data.utilizationChecks ?? []) {
    if (!latest.has(check.isin)) latest.set(check.isin, check);
  }
  const latestRows = [...latest.values()];
  const primary = latestRows[0];
  const primaryTicker = primary ? eventTicker(data, primary.isin) : null;
  const primaryWeight = primaryTicker
    ? holdings.find((h) => h.symbol.toUpperCase() === primaryTicker.toUpperCase())?.weightPct
    : undefined;
  const primarySpentPct =
    primary && primary.totals.originalCr > 0
      ? Math.round((primary.totals.utilizedCr / primary.totals.originalCr) * 100)
      : null;

  const title =
    latestRows.length === 0
      ? "IPO lock-ins in your holdings"
      : latestRows.length === 1 && primaryTicker
        ? primarySpentPct !== null
          ? `${primaryTicker} has spent ${primarySpentPct}% of its IPO cash`
          : `${primaryTicker} IPO proceeds`
        : "IPO cash across your holdings";

  const subtitle =
    latestRows.length === 1 && primary
      ? `Reg-32 monitoring report · ${primary.fiscalPeriod}${
          primaryWeight !== undefined && Number.isFinite(primaryWeight)
            ? ` · position is ${primaryWeight.toFixed(2)}% of portfolio`
            : ""
        }`
      : "Lock-in schedules from exchange notices and proceeds checks from SEBI Reg-32 monitoring reports.";

  return (
    <section
      id="management-ipo"
      className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
      aria-label="Recent IPOs in your portfolio"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Eyebrow>IPO accountability</Eyebrow>
          <h2 className="mt-1 text-base font-semibold tracking-tight text-main">{title}</h2>
          <p className="mt-1 text-[11px] leading-relaxed text-sub">{subtitle}</p>
        </div>
        <div className="shrink-0 text-right text-[10px] leading-relaxed text-dim">
          {latestRows.length > 1 && <p>{latestRows.length} companies · latest report each</p>}
          {data.asOf && <p>As on {statementDateLabel(data.asOf) ?? data.asOf}</p>}
        </div>
      </div>

      {latestRows.length === 0 ? (
        <p className="mt-4 rounded-xl surface-subtle px-4 py-4 text-[11px] leading-relaxed text-sub">
          {data.emptyStates.utilization ?? "No Reg-32 monitoring report is indexed for these holdings."}
        </p>
      ) : (
        latestRows.map((check) => {
          const ticker = eventTicker(data, check.isin);
          const rows = (data.utilization ?? []).filter(
            (r) => r.isin === check.isin && r.fiscalPeriod === check.fiscalPeriod,
          );
          return (
            <CheckBlock
              key={`${check.isin}-${check.fiscalPeriod}-${check.sourceDocId}`}
              check={check}
              rows={rows}
              ticker={ticker}
              showTicker={latestRows.length > 1}
            />
          );
        })
      )}

      <LockinBlock data={data} />
    </section>
  );
}
