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
        <MiniStat label={`STCG ${tax.stcgRatePct}%`} value={money.format(tax.unoffsetStcgTaxInr)} />
        <MiniStat label={`LTCG ${tax.ltcgRatePct}%`} value={money.format(tax.ltcgTaxInr)} />
        <MiniStat label="Harvest net saving" value={money.format(tax.netTaxSavingsInr)} />
        <MiniStat label="Tenure coverage" value={`${tax.tenureCoveragePct.toFixed(0)}%`} />
      </div>

      <div className="rounded-xl surface-subtle px-3 py-2.5">
        <p className="text-[11px] text-sub">
          Net STCG taxable <span className="money font-semibold">{money.format(tax.netStcgTaxableInr)}</span> · Net LTCG before exemption{" "}
          <span className="money">{money.format(tax.netLtcgBeforeExemptionInr)}</span> · ₹1.25L exemption applied{" "}
          <span className="money">{money.format(Math.min(tax.ltcgExemptionInr, tax.netLtcgBeforeExemptionInr))}</span>
        </p>
        {tax.stclAgainstLtcgInr > 0 && (
          <p className="money mt-1 text-[10px] text-dim">
            Excess short-term loss set off against LTCG {money.format(tax.stclAgainstLtcgInr)} (Section 70).
          </p>
        )}
        <p className="mt-1 text-[10px] leading-relaxed text-dim">
          Total estimated tax {money.format(tax.totalEstimatedTaxInr)}. Losses harvested: ST {money.format(tax.harvestableStLossInr)} · LT {money.format(tax.harvestableLtLossInr)}. STT cost on the proposed sales {money.format(tax.sttCostInr)}.
        </p>
      </div>

      {tax.harvestRows.length > 0 ? (
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">Loss-harvest candidates</h3>
            <span className="text-[10px] text-dim">Net saving is after 0.1% delivery STT on listed-equity sales; non-equity commodity ETFs are excluded.</span>
          </div>
          <div className="mt-2 space-y-2">
            {tax.harvestRows.map((r) => (
              <div key={r.symbol} className="min-w-0 rounded-xl surface-subtle px-3 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[11px] text-main">{r.symbol}</span>
                  <span className="money text-[11px] text-[var(--emerald-text)]">{money.format(r.netSavingInr)} net</span>
                </div>
                <p className="money mt-0.5 text-[10px] text-dim">
                  Loss {money.format(r.lossInr)} · offset {money.format(r.taxOffsetInr)} · STT {money.format(r.sttInr)} · {r.assetClass.replaceAll("_", " ")}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-[11px] leading-relaxed text-dim">
          No short-term loss clears the 0.1% delivery STT hurdle, so no harvest trade is recommended.
        </p>
      )}

      {tax.shortTermWinners.length > 0 && (
        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">LTCG-conversion watch</h3>
          <ul className="mt-1.5 space-y-1">
            {tax.shortTermWinners.map((w) => (
              <li key={w.symbol} className="break-words text-[11px] leading-relaxed text-sub">
                <span className="text-main">{w.symbol}</span> · {money.format(w.unrealisedGainInr)} short-term gain — {w.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      {tax.etfFlags.length > 0 && (
        <div className="rounded-xl bg-amber-400/[0.06] px-3 py-2">
          <h3 className="text-[11px] font-semibold text-[var(--amber-text)]">Non-equity ETF flags</h3>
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
        <div className="rounded-xl surface-subtle px-3 py-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">Surveillance strip</h3>
          <p className="money mt-1 text-[11px] text-sub">
            {money.format(surveillance.totalInr)} · {surveillance.totalPct.toFixed(2)}% of portfolio in ASM/GSM or T2T
          </p>
          <p className="mt-0.5 text-[10px] text-dim">
            ASM/GSM {money.format(surveillance.asmInr)} · T2T {money.format(surveillance.t2tInr)} · {surveillance.rows.length} flagged holdings
          </p>
        </div>
      )}

      <p className="break-words text-[10px] leading-relaxed text-dim">
        {tax.disclaimer} Rates: STCG {tax.stcgRatePct}% · LTCG {tax.ltcgRatePct}% above ₹1.25L (both incl. 4% cess) · delivery STT {tax.sttRatePct}%. This is an estimate, not advice.
      </p>
    </div>
  );
}
