"use client";

import type { AuditStatus, PromiseRecord } from "@/lib/promiseLedger";
import { isBoilerplateAuditQuote } from "@/lib/promiseLedger";
import type { PromiseGroup, PromiseLedgerResponse } from "@/lib/uiTypes";

const AUDIT_TONE: Record<AuditStatus, string> = {
  delivered: "bg-[var(--bg-subtle)] text-main border-[var(--border-hairline)]",
  missed: "bg-[var(--rose-bg)] text-[var(--rose-text)] border-[var(--rose-edge)]",
  timeline_slipped: "bg-[var(--amber-bg)] text-[var(--amber-text)] border-[var(--amber-edge)]",
  revised_down: "bg-[var(--amber-bg)] text-[var(--amber-text)] border-[var(--amber-edge)]",
  quietly_dropped: "bg-[var(--rose-bg)] text-[var(--rose-text)] border-[var(--rose-edge)]",
  pending: "bg-[var(--bg-subtle)] text-sub border-[var(--border-hairline)]",
};

const ATTENTION: AuditStatus[] = ["missed", "timeline_slipped", "revised_down", "quietly_dropped"];

function PromiseRow({ promise, labels }: { promise: PromiseRecord; labels: Record<AuditStatus, string> }) {
  return (
    <li key={promise.id} className="min-w-0 rounded-xl surface-subtle px-3 py-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-[11px] font-medium text-main">{promise.targetValueOrMilestone}</p>
          <p className="break-words text-[10px] text-dim">
            {promise.metric} · {promise.targetPeriod ?? "no date"} ·{" "}
            {promise.commitmentType === "hard_commitment" ? "hard commitment" : "soft aspiration"}
          </p>
        </div>
        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${AUDIT_TONE[promise.auditStatus]}`}>
          {labels[promise.auditStatus]}
        </span>
      </div>
      <details className="mt-1 min-w-0">
        <summary className="cursor-pointer text-[10px] text-sub">
          [{promise.fiscalPeriod} · Page {promise.pageNumber}] verbatim commitment
        </summary>
        <p className="mt-1 break-words border-l border-[var(--border-hairline)] pl-2 text-[10px] leading-relaxed text-sub">
          “{promise.verbatimQuote}”
        </p>
      </details>
      {promise.auditEvidenceQuote && !isBoilerplateAuditQuote(promise.auditEvidenceQuote) && (
        <p className="mt-1 break-words text-[10px] leading-relaxed text-dim">
          Audit: “{promise.auditEvidenceQuote.slice(0, 220)}…”{" "}
          {promise.auditDeltaPct !== null && `(${promise.auditDeltaPct}% vs target)`}
        </p>
      )}
    </li>
  );
}

function GroupHeader({ group, flagged }: { group: PromiseGroup; flagged: number }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <span className="text-[11px] font-semibold text-main">{group.symbol}</span>
      <span className="flex flex-wrap items-center gap-1 text-[10px] text-dim">
        {group.counts.missed > 0 && <span className="tint-rose rounded-full px-1.5 py-0.5">{group.counts.missed} missed</span>}
        {group.counts.timeline_slipped > 0 && (
          <span className="tint-amber rounded-full px-1.5 py-0.5">{group.counts.timeline_slipped} slipped</span>
        )}
        {group.counts.quietly_dropped > 0 && (
          <span className="tint-rose rounded-full px-1.5 py-0.5">{group.counts.quietly_dropped} dropped</span>
        )}
        {group.counts.revised_down > 0 && (
          <span className="tint-amber rounded-full px-1.5 py-0.5">{group.counts.revised_down} revised down</span>
        )}
        {flagged === 0 && <span className="money">{group.promises.length} tracked</span>}
      </span>
    </div>
  );
}

/**
 * Promise vs delivery, ordered by what needs a reader's attention: every
 * missed, slipped, revised or dropped commitment is expanded by company.
 * Pending audit and delivered records are grouped behind one disclosure each,
 * so the ledger opens on failures and does not repeat the same 40 rows.
 */
export function PromiseDeliveryLedger({
  ledger,
  loading,
}: {
  ledger: PromiseLedgerResponse | null;
  loading: boolean;
}) {
  if (!ledger) {
    return (
      <section className="surface-card rounded-2xl p-5" aria-label="Promise delivery ledger">
        <h2 className="text-sm font-semibold tracking-tight text-main">Promise delivery ledger</h2>
        <p className="mt-2 text-[11px] leading-relaxed text-dim">
          {loading ? "Reading management commitments…" : "No promise records are stored for these holdings."}
        </p>
      </section>
    );
  }

  const groups = ledger.groups.filter((g) => g.promises.length > 0);
  const attention = groups
    .map((g) => ({ group: g, promises: g.promises.filter((p) => ATTENTION.includes(p.auditStatus)) }))
    .filter((g) => g.promises.length > 0)
    .sort((a, b) => b.promises.length - a.promises.length);

  const pending = groups
    .map((g) => ({ group: g, promises: g.promises.filter((p) => p.auditStatus === "pending") }))
    .filter((g) => g.promises.length > 0);

  const delivered = groups
    .map((g) => ({ group: g, promises: g.promises.filter((p) => p.auditStatus === "delivered") }))
    .filter((g) => g.promises.length > 0);

  const auditedPct =
    ledger.totals.promises > 0 ? Math.round((ledger.totals.audited / ledger.totals.promises) * 100) : 0;

  return (
    <section className="surface-card min-w-0 rounded-2xl p-5" aria-label="Promise delivery ledger">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-main">Promise delivery ledger</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-sub">
            {ledger.totals.audited}/{ledger.totals.promises} audited ({auditedPct}%) ·{" "}
            {ledger.totals.deliveryRatePct === null ? "—" : `${ledger.totals.deliveryRatePct}% delivered`} ·{" "}
            {ledger.totals.hard} hard · {ledger.totals.soft} soft
          </p>
        </div>
        {ledger.totals.pending > 0 && (
          <span className="tint-neutral shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium">
            {ledger.totals.pending} pending audit
          </span>
        )}
      </div>

      {attention.length === 0 ? (
        <p className="mt-3 text-[11px] leading-relaxed text-dim">
          No commitment has been marked missed, slipped, revised or dropped in the audited quarters.
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {attention.map(({ group, promises }) => (
            <div key={group.isin} className="min-w-0 rounded-xl border border-[var(--border-hairline)] px-3 py-2.5">
              <GroupHeader group={group} flagged={promises.length} />
              <ul className="mt-2 space-y-2">
                {promises.map((p) => (
                  <PromiseRow key={p.id} promise={p} labels={ledger.labels} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {pending.length > 0 && (
        <details className="mt-3 min-w-0 rounded-xl surface-subtle">
          <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-2 px-3 py-2.5">
            <span className="text-[11px] font-semibold text-main">Pending audit</span>
            <span className="text-[10px] text-dim">
              {pending.reduce((s, g) => s + g.promises.length, 0)} commitments · {pending.length} companies
            </span>
          </summary>
          <div className="space-y-3 border-t border-[var(--border-hairline)] p-3">
            {pending.map(({ group, promises }) => (
              <div key={group.isin} className="min-w-0">
                <GroupHeader group={group} flagged={0} />
                {group.trackingLabel && (
                  <p className="text-[10px] text-[var(--amber-text)]">{group.trackingLabel}</p>
                )}
                <ul className="mt-1 space-y-2">
                  {promises.map((p) => (
                    <PromiseRow key={p.id} promise={p} labels={ledger.labels} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}

      {delivered.length > 0 && (
        <details className="mt-2 min-w-0 rounded-xl surface-subtle">
          <summary className="flex cursor-pointer list-none flex-wrap items-baseline justify-between gap-2 px-3 py-2.5">
            <span className="text-[11px] font-semibold text-main">Delivered</span>
            <span className="text-[10px] text-dim">
              {delivered.reduce((s, g) => s + g.promises.length, 0)} commitments · {delivered.length} companies
            </span>
          </summary>
          <div className="space-y-3 border-t border-[var(--border-hairline)] p-3">
            {delivered.map(({ group, promises }) => (
              <div key={group.isin} className="min-w-0">
                <GroupHeader group={group} flagged={0} />
                <ul className="mt-1 space-y-2">
                  {promises.map((p) => (
                    <PromiseRow key={p.id} promise={p} labels={ledger.labels} />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      )}

      {ledger.emptyState && <p className="mt-3 text-[11px] leading-relaxed text-dim">{ledger.emptyState}</p>}
    </section>
  );
}
