"use client";

import type { RiskReport } from "@/lib/types";
import type { TaxSummary } from "@/lib/taxEngine";
import type { LockinSummary } from "@/lib/reg32Lockin";
import { money } from "../ui";
import { pctFmt, signedMoney } from "../format";

/**
 * The top valuation strip.
 *
 * One calm card instead of four competing boxes: the portfolio value and its
 * return lead, while risk, tax and IPO exposure sit in a quiet right column
 * separated by a hairline. Every figure is still the exact deterministic
 * output of the engines.
 */
export function KpiStrip({
  risk,
  tax,
  ipoOverhang,
  ipoLoading,
}: {
  risk: RiskReport;
  tax: TaxSummary;
  ipoOverhang: LockinSummary | null;
  ipoLoading: boolean;
}) {
  const surv = risk.surveillance;
  const flaggedInr = surv ? surv.asmInr + surv.t2tInr : 0;
  const flaggedPct = surv ? surv.asmPct + surv.t2tPct : 0;
  const survAlert = surv ? (flaggedPct >= 10 ? "rose" : flaggedInr > 0 ? "amber" : null) : null;
  const unlock = ipoOverhang?.upcoming90;
  const pe = risk.portfolioPe;
  const positive = risk.totals.pnl >= 0;

  return (
    <section className="surface-card rounded-2xl p-5 sm:p-6" aria-label="Portfolio signals">
      <div className="grid gap-6 lg:grid-cols-[1.15fr_1fr] lg:items-center lg:gap-8">
        <div className="min-w-0">
          <p className="text-xs font-medium text-dim">Portfolio value</p>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-2">
            <span className="money text-3xl font-semibold tracking-tight text-main sm:text-4xl">
              {money.format(risk.totals.currentValue)}
            </span>
            <span
              className={`money rounded-full px-2.5 py-1 text-xs font-medium ${positive ? "tint-emerald" : "tint-rose"}`}
            >
              {signedMoney(risk.totals.pnl, money)} ({pctFmt(risk.totals.pnlPct)})
            </span>
          </div>
          <p className="mt-2 text-xs text-dim">
            Invested <span className="money font-medium text-sub">{money.format(risk.totals.invested)}</span> ·{" "}
            <span className="money">{risk.totals.holdingsCount}</span> holdings
          </p>
          <p className="money mt-1 truncate text-xs text-dim">
            {pe.pe !== null
              ? `Weighted P/E ${pe.pe.toFixed(1)}x · ${pe.coveredWeightPct.toFixed(0)}% of value covered`
              : `Weighted P/E unavailable · ${pe.coveredWeightPct.toFixed(0)}% of value covered`}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-3 lg:border-l lg:border-[var(--border-hairline)] lg:pl-8">
          <div className="min-w-0">
            <p className="text-[10px] font-medium uppercase tracking-wide text-dim">Risk exposure</p>
            <p
              className={`money mt-1 truncate text-base font-semibold sm:text-lg ${
                surv && flaggedInr > 0 ? (survAlert === "rose" ? "text-[var(--rose-text)]" : "text-[var(--amber-text)]") : "text-main"
              }`}
            >
              {surv ? money.format(flaggedInr) : "—"}
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-dim">
              {surv
                ? `${flaggedPct.toFixed(2)}% in ASM/GSM + T2T (${surv.rows.length})`
                : "Instrument master unavailable"}
            </p>
          </div>

          <div className="min-w-0">
            <p className="text-[10px] font-medium uppercase tracking-wide text-dim">Tax window</p>
            <p className="money mt-1 truncate text-base font-semibold text-[var(--emerald-text)] sm:text-lg">
              {money.format(tax.netTaxSavingsInr)}
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-dim">
              Harvestable saving before <span className="money">31 Mar</span>
            </p>
          </div>

          <div className="col-span-2 min-w-0 sm:col-span-1">
            <p className="text-[10px] font-medium uppercase tracking-wide text-dim">IPO unlock ≤90d</p>
            <p className="money mt-1 truncate text-base font-semibold text-main sm:text-lg">
              {unlock && unlock.count > 0 ? money.format(unlock.valueInr) : "—"}
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-dim">
              {unlock && unlock.count > 0
                ? `${unlock.pctOfPortfolio.toFixed(2)}% of portfolio across ${unlock.count} holding${unlock.count === 1 ? "" : "s"}`
                : ipoLoading
                  ? "Checking lock-ins…"
                  : "No unlock in the next 90 days"}
            </p>
          </div>
        </div>
      </div>

      <p className="money mt-4 border-t border-[var(--border-hairline)] pt-3 text-[11px] text-dim">
        STCG gains {money.format(tax.grossStcgGainsInr)} · harvestable losses{" "}
        {money.format(tax.harvestableStLossInr)} · estimate, not tax advice
      </p>
    </section>
  );
}
