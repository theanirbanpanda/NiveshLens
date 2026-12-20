"use client";

import { useState } from "react";
import type { AuditStatus, PromiseRecord } from "@/lib/promiseLedger";
import { isBoilerplateAuditQuote } from "@/lib/promiseLedger";
import type { PromiseGroup, PromiseLedgerResponse } from "@/lib/uiTypes";
import {
  Chevron,
  Eyebrow,
  SkeletonCard,
  countWord,
  countWordLower,
  displayCompanyName,
  pluralize,
} from "./editorial";

const ATTENTION: AuditStatus[] = ["missed", "timeline_slipped", "revised_down", "quietly_dropped"];

const STATUS_TONE: Record<AuditStatus, string> = {
  delivered: "tint-emerald",
  missed: "tint-rose",
  timeline_slipped: "tint-amber",
  revised_down: "tint-amber",
  quietly_dropped: "tint-rose",
  pending: "tint-neutral",
};

function TypeBadge({ type }: { type: PromiseRecord["commitmentType"] }) {
  const hard = type === "hard_commitment";
  return (
    <span
      className={`shrink-0 rounded px-1.5 py-0.5 text-[8.5px] font-semibold uppercase tracking-[0.12em] ${
        hard
          ? "bg-[var(--text-primary)] text-[var(--bg-canvas)]"
          : "border border-[var(--border-hairline)] surface-subtle text-dim"
      }`}
    >
      {hard ? "Hard" : "Soft"}
    </span>
  );
}

function PromiseRow({
  promise,
  labels,
}: {
  promise: PromiseRecord;
  labels: Record<AuditStatus, string>;
}) {
  const evidence =
    promise.auditEvidenceQuote && !isBoilerplateAuditQuote(promise.auditEvidenceQuote)
      ? promise.auditEvidenceQuote
      : null;

  return (
    <li className="min-w-0">
      <details className="group min-w-0">
        <summary className="flex cursor-pointer list-none items-start gap-2.5 py-3">
          <TypeBadge type={promise.commitmentType} />
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[9.5px] font-medium ${STATUS_TONE[promise.auditStatus]}`}>
            {labels[promise.auditStatus]}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block break-words text-[12.5px] font-medium leading-snug text-main">
              {promise.targetValueOrMilestone}
            </span>
            <span className="mt-0.5 block break-words text-[10px] leading-relaxed text-dim">
              {promise.metric} · {promise.targetPeriod ?? "no date"}
              {promise.speaker ? ` · ${promise.speaker}` : ""}
            </span>
          </span>
          <Chevron className="mt-0.5" />
        </summary>
        <div className="mb-2 ml-[18px] space-y-1.5 border-l border-[var(--border-hairline)] pl-3">
          <p className="break-words text-[11px] italic leading-relaxed text-sub">
            “{promise.verbatimQuote}”
            <span className="ml-1 not-italic text-dim">
              [{promise.fiscalPeriod} · Page {promise.pageNumber}]
            </span>
          </p>
          {evidence && (
            <p className="break-words text-[10.5px] leading-relaxed text-dim">
              Audit evidence: “{evidence}”
              {promise.auditDeltaPct !== null && ` (${promise.auditDeltaPct}% vs target)`}
            </p>
          )}
        </div>
      </details>
    </li>
  );
}

function attentionFor(group: PromiseGroup): PromiseRecord[] {
  return group.promises.filter((p) => ATTENTION.includes(p.auditStatus));
}

function remainingFor(group: PromiseGroup): PromiseRecord[] {
  return group.promises.filter((p) => !ATTENTION.includes(p.auditStatus));
}

function statusClause(
  status: AuditStatus,
  count: number,
  labels: Record<AuditStatus, string>,
): string | null {
  if (count <= 0) return null;
  const label = labels[status].toLowerCase();
  if (status === "missed") return `${count} ${count === 1 ? "was" : "were"} ${label}`;
  if (status === "quietly_dropped") return `${count} ${count === 1 ? "was" : "were"} quietly dropped`;
  if (status === "revised_down") return `${count} ${count === 1 ? "was" : "were"} revised down`;
  return `${count} slipped`;
}

/**
 * Promise vs delivery, presented as an audit and a company-by-company ledger.
 *
 * Every missed, slipped, revised or dropped commitment is visible in the audit
 * above the fold. Pending and delivered records stay grouped by company so the
 * page can be scanned without repeating the same forty rows.
 */
export function PromiseDeliveryLedger({
  ledger,
  loading,
  companyNames = {},
  weights = {},
}: {
  ledger: PromiseLedgerResponse | null;
  loading: boolean;
  companyNames?: Record<string, string>;
  weights?: Record<string, number>;
}) {
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  if (loading && !ledger) {
    return (
      <div className="space-y-3">
        <SkeletonCard lines={4} />
        <SkeletonCard lines={5} />
      </div>
    );
  }

  if (!ledger) {
    return (
      <section
        id="management-audit"
        className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
        aria-label="Promise audit"
      >
        <span id="management-ledger" className="sr-only" />
        <Eyebrow>The audit</Eyebrow>
        <h2 className="mt-1 text-base font-semibold tracking-tight text-main">Promise records are unavailable</h2>
        <p className="mt-2 text-[11px] leading-relaxed text-sub">
          {loading
            ? "Reading management commitments…"
            : "No promise records are stored for these holdings. Nothing is filled in with placeholder promises."}
        </p>
      </section>
    );
  }

  const groups = ledger.groups.filter((g) => g.promises.length > 0);
  const attentionGroups = groups
    .map((group) => ({ group, promises: attentionFor(group) }))
    .filter((entry) => entry.promises.length > 0)
    .sort((a, b) => b.promises.length - a.promises.length);
  const ledgerGroups = groups
    .map((group) => ({ group, promises: remainingFor(group) }))
    .filter((entry) => entry.promises.length > 0);

  const attentionTotal = attentionGroups.reduce((sum, entry) => sum + entry.promises.length, 0);
  const remainingTotal = ledgerGroups.reduce((sum, entry) => sum + entry.promises.length, 0);
  const totals = ledger.totals;
  const auditedGroups = groups.filter((g) =>
    g.promises.some((p) => p.auditStatus !== "pending"),
  );
  const auditedPeriods = [
    ...new Set(
      groups.flatMap((g) =>
        g.promises
          .filter((p) => p.auditStatus !== "pending")
          .map((p) => p.fiscalPeriod)
          .filter(Boolean),
      ),
    ),
  ];
  const adverseParts = [
    statusClause("missed", totals.missed, ledger.labels),
    statusClause("timeline_slipped", totals.slipped, ledger.labels),
    statusClause("revised_down", totals.revisedDown, ledger.labels),
    statusClause("quietly_dropped", totals.quietlyDropped, ledger.labels),
  ].filter((part): part is string => Boolean(part));

  const attentionSummary =
    attentionTotal > 0
      ? `${adverseParts.join(", ")}${attentionGroups.length === 1 ? ` at ${
          displayCompanyName(companyNames[attentionGroups[0].group.symbol]) ??
          attentionGroups[0].group.symbol
        }` : ` across ${attentionGroups.length} companies`}.`
      : "";

  const auditHeading =
    attentionGroups.length === 1
      ? `${displayCompanyName(companyNames[attentionGroups[0].group.symbol]) ?? attentionGroups[0].group.symbol} committed ${countWordLower(attentionGroups[0].promises.length)}.`
      : attentionGroups.length > 1
        ? `${countWord(attentionTotal)} commitments need a closer read.`
        : "No missed commitments yet.";

  return (
    <div className="space-y-5">
      <section
        id="management-audit"
        className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
        aria-label="Promise audit"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <Eyebrow>The audit</Eyebrow>
            <h2 className="mt-1 text-base font-semibold tracking-tight text-main">{auditHeading}</h2>
          </div>
          <p className="max-w-sm text-right text-[10.5px] leading-relaxed text-dim">
            {attentionTotal > 0
              ? `${attentionSummary} Open one to read the quote and page.`
              : `The auditor has tested ${totals.audited} ${pluralize(totals.audited, "promise")} so far.`}
          </p>
        </div>

        {attentionGroups.length === 0 ? (
          <p className="mt-4 rounded-xl surface-subtle px-4 py-4 text-[11px] leading-relaxed text-sub">
            No commitment has been marked missed, slipped, revised or dropped in the audited quarters.
          </p>
        ) : (
          <div className="mt-2 divide-y divide-[var(--border-hairline)]">
            {attentionGroups.map(({ group, promises }) => (
              <div key={group.isin} className="min-w-0 py-2 first:pt-3 last:pb-0">
                {attentionGroups.length > 1 && (
                  <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-[11.5px] font-semibold text-main">
                      {displayCompanyName(companyNames[group.symbol]) ?? group.symbol}{" "}
                      <span className="text-[9.5px] font-semibold uppercase tracking-wider text-dim">{group.symbol}</span>
                    </p>
                    <span className="text-[10px] text-dim">
                      {promises.length} flagged of {group.promises.length}
                    </span>
                  </div>
                )}
                <ul className="divide-y divide-[var(--border-hairline)]">
                  {promises.map((promise) => (
                    <PromiseRow key={promise.id} promise={promise} labels={ledger.labels} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}

        <p className="mt-3 border-t border-[var(--border-hairline)] pt-3 text-[10px] leading-relaxed text-dim">
          Audited against the next filing. “Missed” means no delivery language was found. Hard means a firm commitment
          with a date or number; soft means an aspiration or direction.
        </p>
      </section>

      <section
        id="management-ledger"
        className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
        aria-label="Promise delivery ledger"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <Eyebrow>The promise ledger</Eyebrow>
            <h2 className="mt-1 text-base font-semibold tracking-tight text-main">
              {attentionTotal > 0
                ? `${countWord(remainingTotal)} more ${pluralize(remainingTotal, "promise")}, by company`
                : `${countWord(remainingTotal)} ${pluralize(remainingTotal, "promise")}, by company`}
            </h2>
          </div>
          <p className="max-w-sm text-right text-[10.5px] leading-relaxed text-dim">
            {attentionTotal > 0 && attentionGroups.length === 1
              ? `${displayCompanyName(companyNames[attentionGroups[0].group.symbol]) ?? attentionGroups[0].group.symbol}’s ${countWordLower(attentionGroups[0].promises.length)} are audited above. `
              : attentionTotal > 0
                ? "Flagged promises are audited above. "
                : ""}
            Open a company to see each promise, its target, speaker and call.
          </p>
        </div>

        {ledgerGroups.length === 0 ? (
          <p className="mt-4 rounded-xl surface-subtle px-4 py-4 text-[11px] leading-relaxed text-sub">
            {remainingTotal === 0
              ? "Every stored promise is already covered in the audit above."
              : ledger.emptyState ?? "No promise records are stored for these holdings."}
          </p>
        ) : (
          <div className="mt-2 divide-y divide-[var(--border-hairline)]">
            {ledgerGroups.map(({ group, promises }) => {
              const open = openGroup === group.isin;
              const delivered = promises.filter((p) => p.auditStatus === "delivered").length;
              const pending = promises.length - delivered;
              const weight = weights[group.symbol.toUpperCase()];
              return (
                <div key={group.isin} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => setOpenGroup(open ? null : group.isin)}
                    aria-expanded={open}
                    className="flex w-full items-center gap-3 py-3 text-left transition hover:bg-[var(--bg-hover)]"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-[12.5px] font-medium text-main">
                          {displayCompanyName(companyNames[group.symbol]) ?? group.symbol}
                        </span>
                        <span className="text-[9.5px] font-semibold uppercase tracking-wider text-dim">
                          {group.symbol}
                        </span>
                      </span>
                      <span className="mt-0.5 block break-words text-[10.5px] leading-relaxed text-dim">
                        {promises.length} {pluralize(promises.length, "promise")} · {group.hardCount} hard ·{" "}
                        {group.softCount} soft
                        {weight !== undefined && Number.isFinite(weight)
                          ? ` · ${weight.toFixed(1)}% of portfolio`
                          : ""}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="hidden text-right text-[9.5px] leading-tight text-dim sm:block">
                        {delivered > 0 && <span className="block text-[var(--emerald-text)]">{delivered} delivered</span>}
                        {pending > 0 && <span className="block">{pending} tracking</span>}
                      </span>
                      <Chevron className={open ? "rotate-90" : ""} />
                    </span>
                  </button>
                  {open && (
                    <div className="min-w-0 pb-2 pl-0 sm:pl-3">
                      <ul className="divide-y divide-[var(--border-hairline)] border-l border-[var(--border-hairline)] pl-3">
                        {promises.map((promise) => (
                          <PromiseRow key={promise.id} promise={promise} labels={ledger.labels} />
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-[var(--border-hairline)] pt-3 text-[10px] leading-relaxed text-dim">
          <span>
            {totals.audited}/{totals.promises} audited
            {totals.deliveryRatePct !== null ? ` · ${totals.deliveryRatePct}% delivered` : ""} ·{" "}
            {totals.hard} hard · {totals.soft} soft
          </span>
          <span>
            {auditedPeriods.length > 0
              ? `Audited calls: ${auditedPeriods.join(", ")}`
              : "No audited quarter is stored yet."}
          </span>
        </div>
      </section>
    </div>
  );
}
