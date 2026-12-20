"use client";

import { useEffect, useMemo, useState } from "react";
import type { RiskReport } from "@/lib/types";
import type { TaxSummary } from "@/lib/taxEngine";
import { TickerAvatar } from "./workspace/TickerAvatar";
import { compactInr, statementDateLabel } from "./format";
import { money } from "./ui";
import {
  Chevron,
  Eyebrow,
  StatCell,
  StatStrip,
  countWord,
  countWordLower,
  displayCompanyName,
  inrExact,
  pluralize,
} from "./workspace/editorial";

const DAY_MS = 86_400_000;

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function parseDate(value?: string): Date | null {
  if (!value) return null;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? null : startOfDay(date);
}

function fiscalWindow(reference: Date): { start: Date; end: Date; startYear: number; endYear: number } {
  const startYear = reference.getMonth() >= 3 ? reference.getFullYear() : reference.getFullYear() - 1;
  return {
    start: new Date(startYear, 3, 1),
    end: new Date(startYear + 1, 2, 31),
    startYear,
    endYear: startYear + 1,
  };
}

function signedLoss(value: number): string {
  return `−${inrExact(value)}`;
}

function surveillanceLine(surveillance: NonNullable<RiskReport["surveillance"]>): string {
  if (surveillance.rows.length === 0) return "Surveillance clear";
  return `${surveillance.rows.length} surveillance ${pluralize(surveillance.rows.length, "flag")}`;
}

/**
 * Tax Savings, rebuilt as an editorial planning page: the harvest headline,
 * the one-line plan, a four-cell estimate strip, the ranked loss list, and the
 * checks to run before selling. Rates and every rupee still come from
 * `lib/taxEngine.ts`; the ASM/GSM/T2T strip still comes from the risk report.
 */
export function TaxSurveillancePanel({
  tax,
  surveillance,
  asOfDate,
  companyNames = {},
}: {
  tax: TaxSummary;
  surveillance?: RiskReport["surveillance"];
  asOfDate?: string;
  companyNames?: Record<string, string>;
}) {
  const [clientToday, setClientToday] = useState<Date | null>(null);

  useEffect(() => {
    setClientToday(startOfDay(new Date()));
  }, []);

  const reference = useMemo(() => parseDate(asOfDate) ?? clientToday, [asOfDate, clientToday]);
  const fiscal = useMemo(() => (reference ? fiscalWindow(reference) : null), [reference]);

  const asOn =
    (asOfDate ? statementDateLabel(asOfDate) : null) ??
    reference?.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) ??
    "the statement date";
  const daysToDeadline =
    fiscal && reference
      ? Math.max(0, Math.round((fiscal.end.getTime() - reference.getTime()) / DAY_MS))
      : null;
  const yearProgress =
    fiscal && reference
      ? Math.max(
          0,
          Math.min(
            100,
            ((reference.getTime() - fiscal.start.getTime()) /
              (fiscal.end.getTime() - fiscal.start.getTime())) *
              100,
          ),
        )
      : null;
  const deadlineLabel = fiscal ? `31 Mar ${fiscal.endYear}` : "31 March";
  const startLabel = fiscal ? `1 Apr ${fiscal.startYear}` : "1 April";

  const rows = tax.harvestRows;
  const lossHoldings = tax.holdings.filter(
    (holding) => holding.assetClass !== "commodity_etf" && holding.shortTermPnl < 0,
  );
  const hasHarvest = rows.length > 0;
  const afterSellingTax = Math.max(0, tax.totalEstimatedTaxInr - tax.netTaxSavingsInr);

  const sumLoss = rows.reduce((sum, row) => sum + row.lossInr, 0);
  const sumOffset = rows.reduce((sum, row) => sum + row.taxOffsetInr, 0);
  const sumStt = rows.reduce((sum, row) => sum + row.sttInr, 0);
  const sumNet = rows.reduce((sum, row) => sum + row.netSavingInr, 0);
  const sumCurrent = rows.reduce((sum, row) => sum + row.currentValue, 0);
  const topRows = rows.slice(0, 3);
  const topLoss = topRows.reduce((sum, row) => sum + row.lossInr, 0);
  const topNet = topRows.reduce((sum, row) => sum + row.netSavingInr, 0);
  const topLossShare = sumLoss > 0 ? (topLoss / sumLoss) * 100 : 0;
  const topNetShare = sumNet > 0 ? (topNet / sumNet) * 100 : 0;

  const headlineOne = hasHarvest
    ? `${countWord(rows.length)} short-term ${pluralize(rows.length, "loss", "losses")}.`
    : lossHoldings.length > 0
      ? `${countWord(lossHoldings.length)} short-term ${pluralize(lossHoldings.length, "loss", "losses")}.`
      : "No short-term losses.";
  const headlineTwo = hasHarvest
    ? `Save ${money.format(tax.netTaxSavingsInr)} before 31 March.`
    : lossHoldings.length > 0
      ? "None clears STT before 31 March."
      : "Nothing to harvest before 31 March.";

  const heroBody = hasHarvest
    ? `You hold ${inrExact(tax.harvestableStLossInr)} of short-term losses across ${countWordLower(
        lossHoldings.length,
      )} ${pluralize(lossHoldings.length, "stock")}. Selling ${
        rows.length === lossHoldings.length
          ? "them"
          : `the ${countWordLower(rows.length)} that clear the 0.1% STT hurdle`
      } before 31 March saves ${money.format(tax.grossTaxSavingsInr)} in short-term tax. After the STT on the sales, the net saving is ${money.format(tax.netTaxSavingsInr)}.`
    : lossHoldings.length > 0
      ? `You hold ${inrExact(tax.harvestableStLossInr)} of short-term losses across ${countWordLower(
          lossHoldings.length,
        )} ${pluralize(lossHoldings.length, "stock")}, but no sale saves more than the 0.1% STT it costs. No harvest trade is suggested before 31 March.`
      : "No equity holding carries a short-term loss in this file. There is no loss to harvest before 31 March.";

  const planNotes: string[] = [];
  if (hasHarvest) {
    planNotes.push(`${inrExact(tax.sttCostInr)} is the 0.1% STT you pay on the sales.`);
  } else {
    planNotes.push("No sale clears the 0.1% STT hurdle, so the plan leaves the tax bill unchanged.");
  }
  if (tax.netLtcgBeforeExemptionInr <= 0) {
    planNotes.push(
      tax.grossLtcgGainsInr === 0
        ? "The ₹1.25 L long-term exemption stays unused because you have no long-term gains."
        : "Long-term losses and the ₹1.25 L exemption leave no taxable long-term gain.",
    );
  } else if (tax.taxableLtcgInr <= 0) {
    planNotes.push("The ₹1.25 L long-term exemption absorbs your long-term gains.");
  } else {
    planNotes.push(`${inrExact(tax.ltcgExemptionInr)} of the long-term exemption is applied.`);
  }
  if (hasHarvest && afterSellingTax > tax.sttCostInr + 0.5) {
    planNotes.push(`${inrExact(afterSellingTax)} of tax remains after the harvest.`);
  }

  const stcgCaption =
    tax.netStcgTaxableInr > 0
      ? `Tax on net short-term gains of ${money.format(tax.netStcgTaxableInr)}. Rate includes 4% cess.`
      : "No net short-term gain after losses. Rate includes 4% cess.";
  const ltcgCaption =
    tax.grossLtcgGainsInr === 0 && tax.longTermLossesInr === 0
      ? "No long-term gains in this file."
      : tax.taxableLtcgInr > 0
        ? `Tax on ${money.format(tax.taxableLtcgInr)} taxable long-term gain after the ₹1.25 L exemption.`
        : "Long-term gains are covered by losses and the ₹1.25 L exemption.";
  const savingCaption = hasHarvest
    ? `${inrExact(tax.grossTaxSavingsInr)} tax removed, less ${inrExact(tax.sttCostInr)} STT.`
    : "No harvest saving clears the 0.1% STT hurdle.";
  const tenureCaption =
    tax.tenureCoveragePct >= 99.95
      ? "Holding period is known for every equity lot."
      : "Holding period is known for this share of equity lots; the rest are treated as short-term.";

  const buildRows: Array<{ label: string; value: string }> = [
    { label: "Gross short-term gains", value: money.format(tax.grossStcgGainsInr) },
    { label: "Short-term losses", value: signedLoss(tax.shortTermLossesInr) },
    { label: "Net STCG taxable", value: money.format(tax.netStcgTaxableInr) },
    { label: `STCG at ${tax.stcgRatePct}%`, value: inrExact(tax.unoffsetStcgTaxInr) },
    { label: "Gross long-term gains", value: money.format(tax.grossLtcgGainsInr) },
    { label: "Long-term losses", value: signedLoss(tax.longTermLossesInr) },
    {
      label: "₹1.25 L exemption applied",
      value: inrExact(Math.min(tax.ltcgExemptionInr, Math.max(0, tax.netLtcgBeforeExemptionInr))),
    },
    { label: "Taxable LTCG", value: money.format(tax.taxableLtcgInr) },
    { label: `LTCG at ${tax.ltcgRatePct}%`, value: inrExact(tax.ltcgTaxInr) },
    ...(tax.stclAgainstLtcgInr > 0
      ? [
          {
            label: "Short-term loss set off against LTCG",
            value: money.format(tax.stclAgainstLtcgInr),
          },
        ]
      : []),
    { label: "Total estimated tax now", value: inrExact(tax.totalEstimatedTaxInr) },
    { label: "Harvestable short-term losses", value: money.format(tax.harvestableStLossInr) },
    { label: "Tax removed by the plan", value: inrExact(tax.grossTaxSavingsInr) },
    { label: `Delivery STT at ${tax.sttRatePct}%`, value: inrExact(tax.sttCostInr) },
    { label: "Net saving after STT", value: inrExact(tax.netTaxSavingsInr) },
  ];

  const checksSummary = [
    tax.shortTermWinners.length === 1
      ? `${tax.shortTermWinners[0].symbol} ${tax.shortTermWinners[0].qtyShortTerm} short-term ${pluralize(
          tax.shortTermWinners[0].qtyShortTerm,
          "unit",
        )}`
      : tax.shortTermWinners.length > 1
        ? `${countWord(tax.shortTermWinners.length)} short-term winners`
        : "No short-term winner",
    tax.etfFlags.length > 0
      ? `${countWord(tax.etfFlags.length)} non-equity ${pluralize(tax.etfFlags.length, "ETF")}`
      : "No ETF flags",
    surveillance ? surveillanceLine(surveillance) : "Surveillance unavailable",
  ].join(" · ");

  return (
    <div className="space-y-5">
      <section className="min-w-0 pt-1" aria-label="Tax savings overview">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-dim">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Tax savings</span>
            <span aria-hidden>·</span>
            <span>As on {asOn}</span>
            <span aria-hidden>·</span>
            <span className="normal-case tracking-normal text-sub">Estimate, not tax advice</span>
          </div>
          <span className="money shrink-0 rounded-full tint-amber px-2.5 py-1 text-[10px] font-semibold normal-case tracking-normal">
            {daysToDeadline === null
              ? `Deadline ${deadlineLabel}`
              : `${daysToDeadline} ${pluralize(daysToDeadline, "day")} to ${deadlineLabel}`}
          </span>
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(300px,0.85fr)] lg:items-start lg:gap-8">
          <div className="min-w-0">
            <h1 className="editorial-serif text-[2.65rem] leading-[0.94] text-main sm:text-6xl">
              <span className="block">{headlineOne}</span>
              <span
                className={`mt-1 block italic ${
                  hasHarvest ? "editorial-accent" : "text-sub"
                }`}
              >
                {headlineTwo}
              </span>
            </h1>
            <p className="mt-4 max-w-2xl text-[13px] leading-relaxed text-sub sm:text-sm">{heroBody}</p>

            <div className="mt-5 max-w-xl">
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
                role="img"
                aria-label={
                  yearProgress === null
                    ? "Fiscal-year progress unavailable"
                    : `${Math.round(yearProgress)}% of the fiscal year has elapsed`
                }
              >
                <div
                  className="h-full rounded-full bg-[var(--amber-text)]"
                  style={{ width: `${yearProgress ?? 0}%` }}
                />
              </div>
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] text-dim">
                <span>{startLabel}</span>
                <span className="money font-medium text-sub">
                  {yearProgress === null ? "Fiscal year progress" : `${Math.round(yearProgress)}% of the year is gone`}
                </span>
                <span>{deadlineLabel}</span>
              </div>
            </div>
          </div>

          <aside
            className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
            aria-label="The plan in one line"
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-[11px] font-medium text-sub">The plan in one line</p>
              <span className="shrink-0 rounded-full surface-subtle px-2 py-0.5 text-[9px] font-medium text-dim">
                Equity only
              </span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="min-w-0">
                <p className="text-[9px] font-semibold uppercase tracking-[0.12em] text-dim">Tax now</p>
                <p className="money mt-1 break-words text-xl font-semibold leading-none tracking-tight text-main">
                  {money.format(tax.totalEstimatedTaxInr)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[9px] font-semibold uppercase tracking-[0.12em] text-dim">Net saving</p>
                <p className="money mt-1 break-words text-xl font-semibold leading-none tracking-tight text-[var(--emerald-text)]">
                  {money.format(tax.netTaxSavingsInr)}
                </p>
              </div>
              <div className="min-w-0">
                <p className="text-[9px] font-semibold uppercase tracking-[0.12em] text-dim">Tax after selling</p>
                <p className="money mt-1 break-words text-xl font-semibold leading-none tracking-tight text-main">
                  {money.format(afterSellingTax)}
                </p>
              </div>
            </div>
            <p className="mt-3 border-t border-[var(--border-hairline)] pt-2.5 text-[10.5px] leading-relaxed text-dim">
              {planNotes.join(" ")}
            </p>
          </aside>
        </div>
      </section>

      <StatStrip>
        <StatCell
          label={`STCG · ${tax.stcgRatePct}%`}
          value={money.format(tax.unoffsetStcgTaxInr)}
          caption={stcgCaption}
        />
        <StatCell
          label={`LTCG · ${tax.ltcgRatePct}%`}
          value={money.format(tax.ltcgTaxInr)}
          caption={ltcgCaption}
        />
        <StatCell
          label="Saving after STT"
          value={money.format(tax.netTaxSavingsInr)}
          caption={savingCaption}
          tone={tax.netTaxSavingsInr > 0 ? "emerald" : "main"}
        />
        <StatCell
          label="Tenure coverage"
          value={`${tax.tenureCoveragePct.toFixed(0)}%`}
          caption={tenureCaption}
        />
      </StatStrip>

      <section
        className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
        aria-label="Short-term loss harvest list"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <Eyebrow>The list</Eyebrow>
            <h2 className="mt-1 flex flex-wrap items-baseline gap-2 text-base font-semibold tracking-tight text-main">
              {hasHarvest
                ? `${countWord(rows.length)} short-term ${pluralize(rows.length, "loss", "losses")}`
                : "No harvest trade recommended"}
              {hasHarvest && (
                <span className="money rounded-full tint-emerald px-2 py-0.5 text-[10px] font-semibold">
                  {rows.length}
                </span>
              )}
            </h2>
          </div>
          <p className="max-w-sm text-right text-[10.5px] leading-relaxed text-dim">
            Largest loss first. Net saving is after 0.1% delivery STT where it applies.
          </p>
        </div>

        {hasHarvest ? (
          <>
            <div className="mt-4 hidden grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 px-1 pb-2 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-dim md:grid">
              <span>Company</span>
              <span className="text-right">Loss</span>
              <span className="text-right">Tax saved</span>
              <span className="text-right">Net saving</span>
            </div>

            <div className="divide-y divide-[var(--border-hairline)]">
              {rows.map((row) => {
                const name = displayCompanyName(companyNames[row.symbol]) ?? row.symbol;
                return (
                  <div
                    key={row.symbol}
                    className="grid grid-cols-3 gap-x-3 gap-y-2 px-1 py-3 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-center md:gap-3"
                  >
                    <div className="col-span-3 flex min-w-0 items-center gap-3 md:col-span-1">
                      <TickerAvatar symbol={row.symbol} size="md" />
                      <div className="min-w-0">
                        <p className="break-words text-[12.5px] font-medium leading-snug text-main">{name}</p>
                        <p className="money mt-0.5 text-[10px] text-dim">
                          {inrExact(row.currentValue)} held
                        </p>
                      </div>
                    </div>

                    <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
                      <span className="text-[9px] font-semibold uppercase tracking-wide text-dim md:hidden">
                        Loss
                      </span>
                      <span className="money text-[13px] font-medium text-[var(--rose-text)]">
                        {signedLoss(row.lossInr)}
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
                      <span className="text-[9px] font-semibold uppercase tracking-wide text-dim md:hidden">
                        Tax saved
                      </span>
                      <span className="min-w-0 text-right">
                        <span className="money block text-[12.5px] font-medium text-main">
                          {inrExact(row.taxOffsetInr)}
                        </span>
                        <span className="money block text-[9.5px] text-dim">
                          STT {inrExact(row.sttInr)}
                        </span>
                      </span>
                    </div>

                    <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
                      <span className="text-[9px] font-semibold uppercase tracking-wide text-dim md:hidden">
                        Net saving
                      </span>
                      <span className="money text-[13px] font-semibold text-[var(--emerald-text)]">
                        +{inrExact(row.netSavingInr)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-2 grid grid-cols-3 gap-x-3 gap-y-2 rounded-xl surface-subtle px-3 py-3 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-center md:gap-3">
              <div className="col-span-3 min-w-0 md:col-span-1">
                <p className="text-[12px] font-semibold text-main">
                  Total · {rows.length} {pluralize(rows.length, "holding")}
                </p>
              </div>
              <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
                <span className="text-[9px] font-semibold uppercase tracking-wide text-dim md:hidden">Loss</span>
                <span className="money text-[13px] font-semibold text-[var(--rose-text)]">
                  {signedLoss(sumLoss)}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
                <span className="text-[9px] font-semibold uppercase tracking-wide text-dim md:hidden">
                  Tax saved
                </span>
                <span className="min-w-0 text-right">
                  <span className="money block text-[12.5px] font-semibold text-main">
                    {inrExact(sumOffset)}
                  </span>
                  <span className="money block text-[9.5px] text-dim">STT {inrExact(sumStt)}</span>
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2 md:block md:text-right">
                <span className="text-[9px] font-semibold uppercase tracking-wide text-dim md:hidden">
                  Net saving
                </span>
                <span className="money text-[13px] font-semibold text-[var(--emerald-text)]">
                  +{inrExact(sumNet)}
                </span>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-[var(--border-hairline)] pt-3 text-[10.5px] leading-relaxed text-dim">
              <p className="max-w-2xl">
                {topRows.length > 1 && rows.length > topRows.length
                  ? `${topRows.map((row) => row.symbol).join(", ")} hold ${Math.round(
                      topLossShare,
                    )}% of the listed loss and ${inrExact(topNet)} of the saving. Selling only those ${
                      topRows.length
                    } captures ${Math.round(topNetShare)}% of it.`
                  : "Every recommended sale is listed above. The saving is net of delivery STT."}
              </p>
              <span className="money shrink-0">Total value {compactInr(sumCurrent)}</span>
            </div>
          </>
        ) : (
          <p className="mt-4 rounded-xl surface-subtle px-4 py-4 text-[11px] leading-relaxed text-sub">
            {lossHoldings.length > 0
              ? `You hold ${inrExact(tax.harvestableStLossInr)} of short-term losses, but no sale clears the 0.1% delivery STT hurdle after the tax offset. No harvest trade is recommended.`
              : "No short-term loss clears the 0.1% delivery STT hurdle, so no harvest trade is recommended."}
          </p>
        )}
      </section>

      <div className="grid gap-3 md:grid-cols-2">
        <details className="group surface-card min-w-0 rounded-2xl px-4 py-3.5 sm:px-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block text-[12px] font-semibold text-main">How the estimate is built</span>
              <span className="money mt-0.5 block text-[10.5px] text-dim">
                {money.format(tax.totalEstimatedTaxInr)} tax now → {money.format(afterSellingTax)} after the plan
              </span>
            </span>
            <Chevron />
          </summary>
          <dl className="mt-3 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)] pt-1">
            {buildRows.map((row) => (
              <div key={row.label} className="flex items-baseline justify-between gap-3 py-1.5">
                <dt className="min-w-0 break-words text-[10.5px] leading-relaxed text-sub">{row.label}</dt>
                <dd className="money shrink-0 text-[10.5px] font-medium text-main">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[10px] leading-relaxed text-dim">
            Section 70 set-off applies short-term losses to STCG first, then to LTCG. The ₹1.25 L LTCG exemption is
            applied before the 13% rate. Delivery STT is non-deductible and is netted from the saving.
          </p>
        </details>

        <details className="group surface-card min-w-0 rounded-2xl px-4 py-3.5 sm:px-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
            <span className="min-w-0">
              <span className="block text-[12px] font-semibold text-main">Before you sell · 3 checks</span>
              <span className="mt-0.5 block break-words text-[10.5px] leading-relaxed text-dim">
                {checksSummary}
              </span>
            </span>
            <Chevron />
          </summary>
          <div className="mt-3 space-y-3 border-t border-[var(--border-hairline)] pt-3">
            <div>
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.12em] text-sub">
                Short-term winner watch
              </h3>
              {tax.shortTermWinners.length > 0 ? (
                <ul className="mt-1.5 space-y-2">
                  {tax.shortTermWinners.map((winner) => (
                    <li key={winner.symbol} className="min-w-0">
                      <p className="flex flex-wrap items-baseline justify-between gap-2 text-[11px]">
                        <span className="font-medium text-main">{winner.symbol}</span>
                        <span className="money text-[var(--emerald-text)]">
                          {inrExact(winner.unrealisedGainInr)} short-term gain
                        </span>
                      </p>
                      <p className="mt-0.5 break-words text-[10px] leading-relaxed text-dim">
                        {winner.message} Current value {inrExact(winner.currentValue)}.
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-[10px] leading-relaxed text-dim">
                  No short-term winner above ₹10,000 is still inside the 12-month window.
                </p>
              )}
            </div>

            <div>
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.12em] text-sub">
                Non-equity ETF flags
              </h3>
              {tax.etfFlags.length > 0 ? (
                <ul className="mt-1.5 space-y-1.5">
                  {tax.etfFlags.map((flag) => (
                    <li key={flag.symbol} className="break-words text-[10px] leading-relaxed text-dim">
                      <span className="font-medium text-[var(--amber-text)]">{flag.symbol}</span> (
                      {flag.assetClass.replaceAll("_", " ")}) — {flag.note}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-[10px] leading-relaxed text-dim">
                  No non-equity ETF is held in this file.
                </p>
              )}
            </div>

            <div>
              <h3 className="text-[10px] font-semibold uppercase tracking-[0.12em] text-sub">
                Surveillance strip
              </h3>
              {surveillance ? (
                <div className="mt-1.5">
                  <p className="money text-[11px] text-sub">
                    {money.format(surveillance.totalInr)} · {surveillance.totalPct.toFixed(2)}% of portfolio in
                    ASM/GSM or T2T
                  </p>
                  <p className="money mt-0.5 text-[10px] text-dim">
                    ASM/GSM {money.format(surveillance.asmInr)} · T2T {money.format(surveillance.t2tInr)} ·{" "}
                    {surveillance.rows.length} flagged {pluralize(surveillance.rows.length, "holding")}
                  </p>
                  {surveillance.rows.length > 0 && (
                    <ul className="mt-1.5 space-y-1">
                      {surveillance.rows.map((row) => (
                        <li key={row.symbol} className="break-words text-[10px] leading-relaxed text-dim">
                          <span className="font-medium text-main">{row.symbol}</span> · {row.category} ·{" "}
                          {row.reason} · {row.weightPct.toFixed(2)}% of portfolio
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <p className="mt-1 text-[10px] leading-relaxed text-dim">
                  The instrument master is unavailable, so ASM/GSM and T2T exposure could not be checked.
                </p>
              )}
            </div>
          </div>
        </details>
      </div>

      <section
        className="surface-card min-w-0 rounded-2xl px-4 py-3.5 sm:px-5"
        aria-label="Tax estimate disclaimer"
      >
        <p className="text-[11.5px] font-medium leading-relaxed text-main">
          Estimate only, not tax advice. Confirm with a chartered accountant before acting.
        </p>
        <details className="group mt-1.5">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[10.5px] text-dim transition hover:text-sub">
            Assumptions and rates
            <Chevron />
          </summary>
          <div className="mt-2 space-y-1.5 border-t border-[var(--border-hairline)] pt-2.5 text-[10px] leading-relaxed text-dim">
            <p className="break-words">{tax.disclaimer}</p>
            <p>
              Rates: STCG {tax.stcgRatePct}% · LTCG {tax.ltcgRatePct}% above ₹1.25 L (both incl. 4% cess) · delivery
              STT {tax.sttRatePct}%.
            </p>
          </div>
        </details>
      </section>
    </div>
  );
}
