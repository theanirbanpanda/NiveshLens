"use client";

import { useEffect, useState } from "react";
import type { HealthBucket, HealthFlag, HealthResponse } from "@/lib/uiTypes";
import { Chevron, Eyebrow, SkeletonCard, pluralize } from "./editorial";

const BUCKETS: Array<{
  id: HealthBucket;
  label: string;
  hint: string;
  dot: string;
  text: string;
}> = [
  {
    id: "red",
    label: "Red flags",
    hint: "Missed promises, margin pressure or surveillance",
    dot: "bg-[var(--rose-text)]",
    text: "text-[var(--rose-text)]",
  },
  {
    id: "watch",
    label: "Watchouts",
    hint: "Soft spots to check again next quarter",
    dot: "bg-[var(--amber-text)]",
    text: "text-[var(--amber-text)]",
  },
  {
    id: "green",
    label: "Positive flags",
    hint: "What the quarter actually got right",
    dot: "bg-[var(--accent-text)]",
    text: "text-[var(--accent-text)]",
  },
];

function HealthFlagRow({ flag, onOpen }: { flag: HealthFlag; onOpen: (ticker: string) => void }) {
  const bucket = BUCKETS.find((b) => b.id === flag.bucket) ?? BUCKETS[0];
  return (
    <details className="group min-w-0">
      <summary className="flex cursor-pointer list-none items-start gap-3 py-3">
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${bucket.dot}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-[13px] font-medium leading-snug text-main">{flag.headline}</span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">{flag.ticker}</span>
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-snug text-sub">
            {flag.company && flag.company !== flag.ticker && (
              <span className="break-words">{flag.company}</span>
            )}
            <span className="rounded-full surface-subtle px-2 py-0.5 text-[10px] font-medium text-sub">
              {flag.sourceLabel}
            </span>
            <span className="money text-[10px] text-dim">{flag.weightPct.toFixed(2)}% of portfolio</span>
          </span>
        </span>
        <Chevron className="mt-1" />
      </summary>
      <div className="mb-2 ml-[20px] space-y-2 border-l border-[var(--border-hairline)] pl-3">
        <p className="break-words text-[11.5px] leading-relaxed text-sub">{flag.summary}</p>
        {flag.verbatimQuote && (
          <blockquote className="break-words border-l-2 border-[var(--border-hairline)] pl-2.5 text-[11px] italic leading-relaxed text-dim">
            “{flag.verbatimQuote}”
            {flag.page !== null && <span className="ml-1 not-italic">[Page {flag.page}]</span>}
          </blockquote>
        )}
        <div className="flex flex-wrap items-center gap-3 text-[10px]">
          <button
            type="button"
            onClick={() => onOpen(flag.ticker)}
            className="font-medium text-[var(--accent-text)] underline-offset-2 hover:underline"
          >
            Open {flag.ticker} brief →
          </button>
          {flag.sourceUrl && (
            <a
              href={flag.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-sub underline-offset-2 hover:text-main hover:underline"
            >
              Source filing
            </a>
          )}
        </div>
      </div>
    </details>
  );
}

/**
 * Management-page health bucket browser. The Overview keeps its compact
 * PortfolioHealthCard; this fuller treatment groups every earnings flag by
 * severity while keeping the quote, page and filing behind one click.
 */
export function ManagementHealthChecks({
  health,
  loading,
  onOpen,
  onRetry,
}: {
  health: HealthResponse | null;
  loading: boolean;
  onOpen: (ticker: string) => void;
  onRetry: () => void;
}) {
  const [bucket, setBucket] = useState<HealthBucket>("red");
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    setShowAll(false);
  }, [bucket]);

  if (loading && !health) {
    return <SkeletonCard lines={4} />;
  }

  if (!health) {
    return (
      <section id="management-health" className="surface-card min-w-0 rounded-2xl p-4 sm:p-5" aria-label="Earnings health checks">
        <Eyebrow>Health checks</Eyebrow>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold tracking-tight text-main">What the filings flag</h2>
          <button
            type="button"
            onClick={onRetry}
            className="rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--accent-text)] transition hover:bg-[var(--bg-hover)]"
          >
            Retry
          </button>
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-sub">
          The earnings flags could not be loaded right now. Nothing is filled in with placeholder flags.
        </p>
      </section>
    );
  }

  const counts = health.counts;
  const active = BUCKETS.find((b) => b.id === bucket) ?? BUCKETS[0];
  const flags = health[bucket];
  const visible = showAll ? flags : flags.slice(0, 6);

  return (
    <section id="management-health" className="surface-card min-w-0 rounded-2xl p-4 sm:p-5" aria-label="Earnings health checks">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Eyebrow>Health checks</Eyebrow>
          <h2 className="mt-1 text-base font-semibold tracking-tight text-main">What the filings flag</h2>
          <p className="mt-1 text-[11px] leading-relaxed text-sub">
            {counts.red} red · {counts.watch} watchouts · {counts.green} positive across{" "}
            {health.coverage.equityHoldings} equity {pluralize(health.coverage.equityHoldings, "holding")}
          </p>
        </div>
        <span className="money shrink-0 text-[10px] text-dim">
          {health.coverage.indexedHoldings}/{health.coverage.equityHoldings} indexed
        </span>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-3" role="group" aria-label="Flag bucket">
        {BUCKETS.map((b) => {
          const isActive = b.id === bucket;
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => setBucket(b.id)}
              aria-pressed={isActive}
              className={`min-w-0 rounded-xl border px-3.5 py-3 text-left transition ${
                isActive
                  ? "border-[var(--border-focus)] bg-[var(--bg-surface)] shadow-[var(--shadow-card)]"
                  : "border-[var(--border-hairline)] surface-subtle hover:border-[var(--border-focus)]"
              }`}
            >
              <span className="flex items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-full ${b.dot}`} aria-hidden />
                <span className="text-[11px] font-medium text-sub">{b.label}</span>
              </span>
              <span className={`money mt-2 block text-2xl font-semibold leading-none tracking-tight ${b.text}`}>
                {counts[b.id]}
              </span>
              <span className="mt-1.5 block text-[10.5px] leading-snug text-dim">{b.hint}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 divide-y divide-[var(--border-hairline)]">
        {flags.length === 0 ? (
          <p className="py-6 text-center text-[11px] leading-relaxed text-dim">
            {health.emptyState ?? `No ${active.label.toLowerCase()} in this portfolio.`}
          </p>
        ) : (
          visible.map((flag) => <HealthFlagRow key={flag.id} flag={flag} onOpen={onOpen} />)
        )}
      </div>

      {flags.length > 6 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-1 w-full rounded-lg py-2 text-[11px] font-medium text-sub transition hover:bg-[var(--bg-hover)] hover:text-main"
        >
          {showAll
            ? "Show fewer"
            : `Show ${flags.length - 6} more ${active.label.toLowerCase()}`}
        </button>
      )}

      <p className="mt-3 border-t border-[var(--border-hairline)] pt-3 text-[10px] leading-relaxed text-dim">
        Classified from quote-verified concall bullets, the audited promise ledger, cached fundamentals, Reg-32
        filings and the exchange surveillance list.
        {health.coverage.unindexed.length > 0 &&
          ` ${health.coverage.unindexed.length} holding${
            health.coverage.unindexed.length === 1 ? " has" : "s have"
          } no indexed transcript yet (${health.coverage.unindexed.slice(0, 5).join(", ")}${
            health.coverage.unindexed.length > 5 ? "…" : ""
          }).`}
      </p>
    </section>
  );
}
