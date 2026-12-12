"use client";

import type { RiskReport } from "@/lib/types";
import type { TaxSummary } from "@/lib/taxEngine";
import type { LockinSummary } from "@/lib/reg32Lockin";
import { money } from "../ui";
import { Kpi } from "./shared";
import { pctFmt, signedMoney, tone } from "../format";

/**
 * Four money signals, in the order a retail investor usually needs them:
 * what the portfolio is worth, what it has made, what is exposed to exchange
 * or lock-in risk, and what tax can still be salvaged this financial year.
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

  return (
    <section className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4" aria-label="Portfolio signals">
      <Kpi label="Portfolio value & cost">
        <p className="money text-lg font-semibold tracking-tight text-slate-100 sm:text-2xl">
          {money.format(risk.totals.currentValue)}
        </p>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          <span className="money">{money.format(risk.totals.invested)}</span> invested ·{" "}
          <span className="money">{risk.totals.holdingsCount}</span> holdings
        </p>
      </Kpi>

      <Kpi label="Unrealized P&L">
        <p className={`money text-lg font-semibold tracking-tight sm:text-2xl ${tone(risk.totals.pnl)}`}>
          {signedMoney(risk.totals.pnl, money)}
        </p>
        <p className={`money mt-1 text-[11px] font-medium ${tone(risk.totals.pnl)}`}>
          {pctFmt(risk.totals.pnlPct)} on cost
        </p>
        <p className="money mt-0.5 truncate text-[10px] text-slate-500">
          {pe.pe !== null
            ? `P/E ${pe.pe.toFixed(1)}x · ${pe.coveredWeightPct.toFixed(0)}% covered`
            : `P/E — · ${pe.coveredWeightPct.toFixed(0)}% covered`}
        </p>
      </Kpi>

      <Kpi label="Key risk exposure" alert={survAlert}>
        <p
          className={`money text-lg font-semibold tracking-tight sm:text-2xl ${
            surv && flaggedInr > 0 ? (survAlert === "rose" ? "text-rose-300" : "text-amber-300") : "text-slate-100"
          }`}
        >
          {surv ? money.format(flaggedInr) : "—"}
        </p>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          {surv
            ? `${flaggedPct.toFixed(2)}% in ASM/GSM + T2T (${surv.rows.length} holding${surv.rows.length === 1 ? "" : "s"})`
            : "Instrument master unavailable"}
        </p>
        <p className="money mt-0.5 truncate text-[10px] text-slate-500">
          {unlock && unlock.count > 0
            ? `${money.format(unlock.valueInr)} · ${unlock.pctOfPortfolio.toFixed(2)}% IPO unlock ≤90d`
            : ipoLoading
              ? "Loading IPO lock-ins…"
              : "No IPO unlock in 90 days"}
        </p>
      </Kpi>

      <Kpi label="FY26–27 tax-loss window">
        <p className="money text-lg font-semibold tracking-tight text-emerald-300 sm:text-2xl">
          {money.format(tax.netTaxSavingsInr)}
        </p>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
          Harvestable STCG saving before <span className="money">31 Mar</span>
        </p>
        <p className="money mt-0.5 truncate text-[10px] text-slate-500">
          STCG {money.format(tax.grossStcgGainsInr)} · losses {money.format(tax.harvestableStLossInr)}
        </p>
      </Kpi>
    </section>
  );
}
