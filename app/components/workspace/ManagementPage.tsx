"use client";

import { useMemo } from "react";
import type { AuditStatus } from "@/lib/promiseLedger";
import type {
  ApiHolding,
  FlagsResponse,
  IpoAccountabilityResponse,
  PortfolioAnnouncement,
  PromiseLedgerResponse,
} from "@/lib/uiTypes";
import { statementDateLabel } from "../format";
import { AnnouncementsFeed } from "./AnnouncementsFeed";
import { ManagementHealthChecks } from "./ManagementHealthChecks";
import { PromiseDeliveryLedger } from "./PromiseDeliveryLedger";
import { RecentIposPanel } from "./RecentIposPanel";
import type { AnnouncementsState } from "./useAnnouncements";
import {
  Eyebrow,
  StatCell,
  StatStrip,
  countWord,
  displayCompanyName,
  joinWithAnd,
  pluralize,
} from "./editorial";

const ATTENTION: AuditStatus[] = ["missed", "timeline_slipped", "revised_down", "quietly_dropped"];

function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * Management, redesigned as one editorial page: a promise headline, a compact
 * ledger summary, then the audit, health checks, exchange filings and IPO cash
 * in a single scroll. Every number comes from the same deterministic engines as
 * before; the old sub-tabs are now anchor pills so filtering stays intact.
 */
export function ManagementPage({
  holdings,
  asOfDate,
  flags,
  flagsLoading,
  ledger,
  ledgerLoading,
  diagnosticsError,
  recentIpos,
  diagnosticsLoading,
  announcements,
  announcementViewKey,
  companyNames,
  onOpen,
  onRetryHealth,
  onAskAnnouncement,
}: {
  holdings: ApiHolding[];
  asOfDate?: string;
  flags: FlagsResponse | null;
  flagsLoading: boolean;
  ledger: PromiseLedgerResponse | null;
  ledgerLoading: boolean;
  diagnosticsError: string | null;
  recentIpos: IpoAccountabilityResponse | null;
  diagnosticsLoading: boolean;
  announcements: AnnouncementsState;
  announcementViewKey: number;
  companyNames: Record<string, string>;
  onOpen: (ticker: string) => void;
  onRetryHealth: () => void;
  onAskAnnouncement: (item: PortfolioAnnouncement) => void;
}) {
  const health = flags?.health ?? null;
  const totals = ledger?.totals ?? null;
  const groups = useMemo(
    () => (ledger?.groups ?? []).filter((group) => group.promises.length > 0),
    [ledger],
  );
  const attentionGroups = useMemo(
    () =>
      groups
        .map((group) => ({
          group,
          promises: group.promises.filter((promise) => ATTENTION.includes(promise.auditStatus)),
        }))
        .filter((entry) => entry.promises.length > 0),
    [groups],
  );
  const auditedGroups = useMemo(
    () => groups.filter((group) => group.promises.some((promise) => promise.auditStatus !== "pending")),
    [groups],
  );
  const auditedPeriods = useMemo(
    () => [
      ...new Set(
        groups.flatMap((group) =>
          group.promises
            .filter((promise) => promise.auditStatus !== "pending")
            .map((promise) => promise.fiscalPeriod)
            .filter(Boolean),
        ),
      ),
    ],
    [groups],
  );
  const weights = useMemo(
    () =>
      Object.fromEntries(
        holdings.map((holding) => [holding.symbol.toUpperCase(), holding.weightPct]),
      ) as Record<string, number>,
    [holdings],
  );
  const largest = useMemo(
    () =>
      holdings.reduce<ApiHolding | null>(
        (top, holding) => (!top || holding.weightPct > top.weightPct ? holding : top),
        null,
      ),
    [holdings],
  );

  const asOn = asOfDate ? statementDateLabel(asOfDate) ?? asOfDate : null;
  const equityHoldings = health?.coverage.equityHoldings ?? groups.length;
  const attentionTotal = attentionGroups.reduce((sum, entry) => sum + entry.promises.length, 0);
  const attentionSymbols = attentionGroups.map((entry) => entry.group.symbol);
  const singleAttention = attentionSymbols.length === 1 ? attentionSymbols[0] : null;
  const singleName = singleAttention
    ? displayCompanyName(companyNames[singleAttention]) ?? singleAttention
    : null;
  const singleWeight = singleAttention ? weights[singleAttention] : undefined;

  const adverse = totals
    ? [
        totals.missed > 0 ? `${totals.missed} ${totals.missed === 1 ? "was" : "were"} missed` : null,
        totals.slipped > 0 ? `${totals.slipped} slipped` : null,
        totals.revisedDown > 0
          ? `${totals.revisedDown} ${totals.revisedDown === 1 ? "was" : "were"} revised down`
          : null,
        totals.quietlyDropped > 0
          ? `${totals.quietlyDropped} ${totals.quietlyDropped === 1 ? "was" : "were"} quietly dropped`
          : null,
      ].filter((part): part is string => Boolean(part))
    : [];

  const scope =
    singleAttention && singleName
      ? `, all at ${singleName}${
          singleWeight !== undefined && Number.isFinite(singleWeight)
            ? largest && largest.symbol.toUpperCase() === singleAttention
              ? `, your largest holding at ${singleWeight.toFixed(1)}%`
              : ` (${singleWeight.toFixed(1)}% of your portfolio)`
            : ""
        }`
      : attentionSymbols.length > 1
        ? ` across ${attentionSymbols.length} companies`
        : "";

  const headlineOne = totals
    ? `${countWord(totals.promises)} ${pluralize(totals.promises, "promise")}.`
    : "Management promises.";
  const headlineTwo = totals
    ? attentionTotal > 0
      ? `${countWord(attentionTotal)} did not land.`
      : totals.audited > 0 && totals.delivered > 0
        ? `${countWord(totals.delivered)} delivered.`
        : totals.promises > 0
          ? "Waiting on the next filing."
          : "Nothing on record."
    : ledgerLoading
      ? "Reading the record."
      : "Nothing on record.";

  const heroBody = totals
    ? `Management of ${equityHoldings} indexed ${pluralize(
        equityHoldings,
        "holding",
      )} made ${totals.promises} ${pluralize(totals.promises, "promise")} — ${
        totals.hard
      } hard ${pluralize(totals.hard, "commitment")} and ${totals.soft} soft ${pluralize(
        totals.soft,
        "goal",
      )}. ${
        totals.audited === 0
          ? "No promise has been audited yet."
          : adverse.length > 0
            ? `The auditor has tested ${totals.audited} of them. ${joinWithAnd(adverse)}${scope}.`
            : totals.delivered > 0
              ? `The auditor has tested ${totals.audited} of them. ${totals.delivered} ${
                  totals.delivered === 1 ? "was" : "were"
                } delivered.`
              : `The auditor has tested ${totals.audited} of them; nothing has been marked delivered yet.`
      }`
    : health
      ? `${health.counts.red} red flags, ${health.counts.watch} watchouts and ${health.counts.green} green flags across ${health.coverage.equityHoldings} equity holdings. The promise ledger is still loading.`
      : "Reading the promise ledger and earnings flags for your holdings.";

  const missedDisplay = totals ? totals.missed + totals.quietlyDropped : 0;
  const slippedDisplay = totals ? totals.slipped + totals.revisedDown : 0;
  const stillTracking = totals?.pending ?? 0;
  const delivered = totals?.delivered ?? 0;
  const totalPromises = totals?.promises ?? 0;
  const share = (count: number) => (totalPromises > 0 ? (count / totalPromises) * 100 : 0);

  const summaryFooter = totals
    ? `${totals.audited} of ${totals.promises} ${pluralize(
        totals.promises,
        "promise",
      )} ${totals.audited === 1 ? "has" : "have"} been audited so far${
        auditedGroups.length === 1
          ? `, all at ${displayCompanyName(companyNames[auditedGroups[0].symbol]) ?? auditedGroups[0].symbol}`
          : auditedGroups.length > 1
            ? ` across ${auditedGroups.length} companies`
            : ""
      }. ${
        totals.pending > 0
          ? `The other ${totals.pending} ${totals.pending === 1 ? "waits" : "wait"} for the next quarter’s filings.`
          : "Every stored promise has been reviewed."
      } ${
        totals.delivered > 0
          ? `${totals.delivered} ${totals.delivered === 1 ? "was" : "were"} marked delivered.`
          : "No promise has been marked delivered yet."
      }`
    : ledgerLoading
      ? "Loading the promise ledger…"
      : "The promise ledger could not be loaded.";

  const auditedCaption = totals
    ? totals.audited === 0
      ? "No promise audited yet"
      : auditedGroups.length === 1
        ? `All at ${displayCompanyName(companyNames[auditedGroups[0].symbol]) ?? auditedGroups[0].symbol}${
            auditedPeriods.length === 1 ? ` · ${auditedPeriods[0]} call` : ""
          }`
        : `Across ${auditedGroups.length} companies${
            auditedPeriods.length === 1 ? ` · ${auditedPeriods[0]} call` : ""
          }`
    : "Reading the ledger…";

  const missedCaption = totals
    ? attentionTotal === 0
      ? "Nothing missed yet"
      : [
          `${totals.missed} missed`,
          `${totals.slipped} slipped`,
          totals.revisedDown > 0 ? `${totals.revisedDown} revised` : null,
          totals.quietlyDropped > 0 ? `${totals.quietlyDropped} dropped` : null,
        ]
          .filter(Boolean)
          .join(" · ")
    : "Reading the ledger…";

  const deliveredCaption = totals
    ? totals.audited > 0
      ? `${totals.deliveryRatePct ?? 0}% delivery on the ${totals.audited} audited ${pluralize(
          totals.audited,
          "promise",
        )}`
      : "No audited promise yet"
    : "Reading the ledger…";

  const anchors = [
    { id: "management-audit", label: "See the audit" },
    { id: "management-ledger", label: "All promises" },
    { id: "management-filings", label: "Filings" },
    { id: "management-ipo", label: "IPO cash" },
  ];

  return (
    <div className="space-y-5">
      <section className="min-w-0 pt-1" aria-label="Management overview">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-dim">
          <span>Management</span>
          <span aria-hidden>·</span>
          <span>As on {asOn ?? "the statement date"}</span>
          <span aria-hidden>·</span>
          <span className="normal-case tracking-normal text-sub">
            Concall promises · exchange filings · IPO cash
          </span>
        </div>

        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(300px,0.85fr)] lg:items-start lg:gap-8">
          <div className="min-w-0">
            <h1 className="editorial-serif text-[2.65rem] leading-[0.94] text-main sm:text-6xl">
              <span className="block">{headlineOne}</span>
              <span
                className={`mt-1 block italic ${
                  attentionTotal > 0
                    ? "editorial-accent"
                    : delivered > 0
                      ? "text-[var(--emerald-text)]"
                      : "text-sub"
                }`}
              >
                {headlineTwo}
              </span>
            </h1>
            <p className="mt-4 max-w-2xl text-[13px] leading-relaxed text-sub sm:text-sm">{heroBody}</p>

            <div className="mt-5 flex flex-wrap items-center gap-2">
              {anchors.map((anchor, index) => (
                <button
                  key={anchor.id}
                  type="button"
                  onClick={() => scrollTo(anchor.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium transition ${
                    index === 0
                      ? "bg-[var(--text-primary)] text-[var(--bg-canvas)] hover:opacity-85"
                      : "border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-sub hover:border-[var(--border-focus)] hover:text-main"
                  }`}
                >
                  {anchor.label}
                  <span aria-hidden className="text-[10px] opacity-70">
                    ↓
                  </span>
                </button>
              ))}
            </div>
          </div>

          <aside
            className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
            aria-label="Promise ledger summary"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-sub">Promise ledger</p>
                <p className="mt-0.5 text-[10px] text-dim">
                  {groups.length > 0 ? groups.length : equityHoldings} companies · concall promises
                </p>
              </div>
              <span className="shrink-0 rounded-full surface-subtle px-2 py-0.5 text-[9px] font-medium text-dim">
                {ledger ? `${totals?.promises ?? 0} tracked` : "Loading"}
              </span>
            </div>

            <div
              className="mt-3 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]"
              aria-hidden
            >
              {missedDisplay > 0 && (
                <span className="h-full bg-[var(--rose-text)]" style={{ width: `${share(missedDisplay)}%` }} />
              )}
              {slippedDisplay > 0 && (
                <span className="h-full bg-[var(--amber-text)]" style={{ width: `${share(slippedDisplay)}%` }} />
              )}
              {delivered > 0 && (
                <span
                  className="h-full bg-[var(--emerald-strong)]"
                  style={{ width: `${share(delivered)}%` }}
                />
              )}
              {stillTracking > 0 && (
                <span
                  className="h-full bg-[var(--border-focus)]"
                  style={{ width: `${share(stillTracking)}%` }}
                />
              )}
            </div>

            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="min-w-0">
                <p
                  className={`money text-2xl font-semibold leading-none tracking-tight ${
                    missedDisplay > 0 ? "text-[var(--rose-text)]" : "text-main"
                  }`}
                >
                  {totals ? missedDisplay : "—"}
                </p>
                <p className="mt-1 text-[10px] text-dim">Missed</p>
              </div>
              <div className="min-w-0">
                <p
                  className={`money text-2xl font-semibold leading-none tracking-tight ${
                    slippedDisplay > 0 ? "text-[var(--amber-text)]" : "text-main"
                  }`}
                >
                  {totals ? slippedDisplay : "—"}
                </p>
                <p className="mt-1 text-[10px] text-dim">Slipped</p>
              </div>
              <div className="min-w-0">
                <p className="money text-2xl font-semibold leading-none tracking-tight text-main">
                  {totals ? stillTracking : "—"}
                </p>
                <p className="mt-1 text-[10px] text-dim">Still tracking</p>
              </div>
            </div>

            <p className="mt-3 border-t border-[var(--border-hairline)] pt-2.5 text-[10.5px] leading-relaxed text-dim">
              {summaryFooter}
            </p>
          </aside>
        </div>
      </section>

      {diagnosticsError && (
        <p className="break-words rounded-xl border border-[var(--amber-edge)] bg-[var(--amber-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--amber-text)]">
          {diagnosticsError}
        </p>
      )}

      <StatStrip>
        <StatCell
          label="Promises"
          value={totals ? String(totals.promises) : "—"}
          caption={
            totals
              ? `${totals.hard} hard commitments · ${totals.soft} soft goals`
              : "Reading the promise ledger…"
          }
        />
        <StatCell
          label="Tested so far"
          value={totals ? String(totals.audited) : "—"}
          caption={auditedCaption}
        />
        <StatCell
          label="Missed or slipped"
          value={totals ? String(attentionTotal) : "—"}
          caption={missedCaption}
          tone={attentionTotal > 0 ? "rose" : "main"}
        />
        <StatCell
          label="Delivered"
          value={totals ? String(delivered) : "—"}
          caption={deliveredCaption}
          tone={delivered > 0 ? "emerald" : "main"}
        />
      </StatStrip>

      <PromiseDeliveryLedger
        ledger={ledger}
        loading={ledgerLoading}
        companyNames={companyNames}
        weights={weights}
      />

      <ManagementHealthChecks
        health={health}
        loading={flagsLoading}
        onOpen={onOpen}
        onRetry={onRetryHealth}
      />

      <AnnouncementsFeed
        key={announcementViewKey}
        state={announcements}
        holdings={holdings}
        onAsk={onAskAnnouncement}
      />

      {recentIpos ? (
        <RecentIposPanel
          data={recentIpos}
          holdings={holdings.map((holding) => ({
            symbol: holding.symbol,
            weightPct: holding.weightPct,
          }))}
        />
      ) : (
        <section
          id="management-ipo"
          className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
          aria-label="IPO accountability"
        >
          <Eyebrow>IPO accountability</Eyebrow>
          <h2 className="mt-1 text-base font-semibold tracking-tight text-main">
            {diagnosticsLoading ? "Reading IPO lock-ins and Reg-32 reports" : "No IPO lock-in or Reg-32 record"}
          </h2>
          <p className="mt-2 text-[11px] leading-relaxed text-sub">
            {diagnosticsLoading
              ? "Checking exchange lock-in schedules and SEBI Reg-32 monitoring reports for these holdings…"
              : "No recent IPO or Reg-32 lock-in records are stored for these holdings. Nothing is filled in with placeholder dates."}
          </p>
        </section>
      )}
    </div>
  );
}
