"use client";

import type { TaxSummary } from "@/lib/taxEngine";
import type { RiskReport } from "@/lib/types";
import { MiniStat, money } from "./ui";

/**
 * Tax + surveillance panel. Rates and the 0.1% delivery STT hurdle live in
 * `lib/taxEngine.ts`; this file renders the estimate and the ASM/GSM/T2T strip.
 */
export function TaxSurveillancePanel({ tax, surveillance }: { tax: TaxSummary; surveillance?: RiskReport["surveillance"] }) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MiniStat label="STCG 20.8%" value={money.format(tax.unoffsetStcgTaxInr)} />
        <MiniStat label="LTCG 12.5%" value={money.format(tax.ltcgTaxInr)} />
        <MiniStat label="Harvest net saving" value={money.format(tax.netTaxSavingsInr)} />
        <MiniStat label="Tenure coverage" value={`${tax.tenureCoveragePct.toFixed(0)}%`} />
      </div>

      <div className="rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2.5">
        <p className="text-[11px] text-slate-300">
          Net STCG taxable <span className="money font-semibold">{money.format(tax.netStcgTaxableInr)}</span> · Net LTCG before exemption{" "}
          <span className="money">{money.format(tax.netLtcgBeforeExemptionInr)}</span> · ₹1.25L exemption applied{" "}
          <span className="money">{money.format(Math.min(tax.ltcgExemptionInr, tax.netLtcgBeforeExemptionInr))}</span>
        </p>
        <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
          Total estimated tax {money.format(tax.totalEstimatedTaxInr)}. Losses harvested: ST {money.format(tax.harvestableStLossInr)} · LT {money.format(tax.harvestableLtLossInr)}. STT cost on the proposed sales {money.format(tax.sttCostInr)}.
        </p>
      </div>

      {tax.harvestRows.length > 0 ? (
        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Loss-harvest candidates</h3>
          <div className="mt-2 space-y-2">
            {tax.harvestRows.map((r) => (
              <div key={r.symbol} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[11px] text-slate-200">{r.symbol}</span>
                  <span className="money text-[11px] text-emerald-300">{money.format(r.netSavingInr)} net</span>
                </div>
                <p className="money mt-0.5 text-[10px] text-slate-500">
                  Loss {money.format(r.lossInr)} · offset {money.format(r.taxOffsetInr)} · STT {money.format(r.sttInr)} · {r.assetClass.replaceAll("_", " ")}
                </p>
                <p className="mt-0.5 break-words text-[10px] leading-relaxed text-slate-500">{r.reason}</p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-[11px] leading-relaxed text-slate-500">
          No short-term loss clears the 0.1% delivery STT hurdle, so no harvest trade is recommended.
        </p>
      )}

      {tax.shortTermWinners.length > 0 && (
        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">LTCG-conversion watch</h3>
          <ul className="mt-1.5 space-y-1">
            {tax.shortTermWinners.map((w) => (
              <li key={w.symbol} className="break-words text-[11px] leading-relaxed text-slate-400">
                <span className="text-slate-200">{w.symbol}</span> · {money.format(w.unrealisedGainInr)} short-term gain — {w.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {tax.etfFlags.length > 0 && (
        <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] px-3 py-2">
          <h3 className="text-[11px] font-semibold text-amber-200">Non-equity ETF flags</h3>
          <ul className="mt-1 space-y-1">
            {tax.etfFlags.map((f) => (
              <li key={f.symbol} className="break-words text-[10px] leading-relaxed text-amber-100/90">
                <span className="font-medium">{f.symbol}</span> ({f.assetClass.replaceAll("_", " ")}) — {f.note}
              </li>
            ))}
          </ul>
        </div>
      )}

      {surveillance && (
        <div className="rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Surveillance strip</h3>
          <p className="money mt-1 text-[11px] text-slate-300">
            {money.format(surveillance.totalInr)} · {surveillance.totalPct.toFixed(2)}% of portfolio in ASM/GSM or T2T
          </p>
          <p className="mt-0.5 text-[10px] text-slate-500">
            ASM/GSM {money.format(surveillance.asmInr)} · T2T {money.format(surveillance.t2tInr)} · {surveillance.rows.length} flagged holdings
          </p>
        </div>
      )}

      <p className="break-words text-[10px] leading-relaxed text-slate-500">
        {tax.disclaimer} Rates: STCG {tax.stcgRatePct}% · LTCG {tax.ltcgRatePct}% above ₹1.25L · delivery STT {tax.sttRatePct}%. This is an estimate, not advice.
      </p>
    </div>
  );
}
