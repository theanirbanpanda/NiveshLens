"use client";

import { useState } from "react";
import type { HealthBucket, HealthFlag, HealthResponse } from "@/lib/uiTypes";

const TABS: Array<{ id: HealthBucket; label: string }> = [
  { id: "red", label: "Red flags" },
  { id: "watch", label: "Watchouts" },
  { id: "green", label: "Positive flags" },
];

const TONE: Record<HealthBucket, { dot: string; pill: string; label: string }> = {
  red: { dot: "bg-[var(--rose-text)]", pill: "tint-rose", label: "Red flags" },
  watch: { dot: "bg-[var(--amber-text)]", pill: "tint-amber", label: "Watchouts" },
  green: { dot: "bg-[var(--accent-text)]", pill: "tint-accent", label: "Positive flags" },
};

function HealthRow({ flag, onOpen }: { flag: HealthFlag; onOpen: (ticker: string) => void }) {
  const tone = TONE[flag.bucket];
  return (
    <details className="min-w-0 rounded-xl px-2 py-1.5 transition hover:bg-[var(--bg-hover)] sm:px-2.5">
      <summary className="flex cursor-pointer list-none items-start gap-2.5">
        <span className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-[13px] font-medium leading-snug text-main">{flag.headline}</span>
            <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">{flag.ticker}</span>
          </span>
          <span className="mt-0.5 block break-words text-[11px] leading-snug text-sub">{flag.company}</span>
        </span>
        <span className="hidden shrink-0 items-center gap-2 sm:flex">
          <span className="money text-[11px] font-medium text-sub">{flag.weightPct.toFixed(2)}%</span>
          <span className={`max-w-[170px] truncate rounded-full px-2 py-0.5 text-[10px] font-medium ${tone.pill}`}>
            {flag.sourceLabel}
          </span>
        </span>
      </summary>
      <div className="mt-2 space-y-2 border-l border-[var(--border-hairline)] pl-3 sm:ml-3">
        <p className="break-words text-[11px] leading-relaxed text-sub">{flag.summary}</p>
        <div className="flex flex-wrap items-center gap-2 text-[10px] text-dim sm:hidden">
          <span className={`rounded-full px-2 py-0.5 font-medium ${tone.pill}`}>{flag.sourceLabel}</span>
          <span className="money">{flag.weightPct.toFixed(2)}% of portfolio</span>
        </div>
        {flag.verbatimQuote && (
          <blockquote className="break-words border-l-2 border-[var(--border-hairline)] pl-2.5 text-[11px] italic leading-relaxed text-dim">
            “{flag.verbatimQuote}”
            {flag.page !== null && <span className="ml-1 not-italic text-dim">[Page {flag.page}]</span>}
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
 * Portfolio health: the same flags in two densities. Compact is the overview
 * card (one bucket at a time, top five rows); full is the management view (all
 * three buckets stacked). Every headline is four to eight words; the arithmetic
 * and the verbatim quote live behind the row disclosure.
 */
export function PortfolioHealthCard({
  health,
  loading,
  onOpen,
  onViewAll,
  variant = "compact",
  id,
  onRetry,
}: {
  health: HealthResponse | null;
  loading: boolean;
  onOpen: (ticker: string) => void;
  onViewAll?: () => void;
  variant?: "compact" | "full";
  id?: string;
  onRetry?: () => void;
}) {
  const [tab, setTab] = useState<HealthBucket>("red");

  if (loading && !health) {
    return (
      <section id={id} className="surface-card rounded-2xl p-5" aria-label="Portfolio health">
        <div className="h-4 w-32 animate-pulse rounded bg-[var(--bg-subtle)]" />
        <div className="mt-4 space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-9 animate-pulse rounded-lg bg-[var(--bg-subtle)]" />
          ))}
        </div>
      </section>
    );
  }

  if (!health) {
    return (
      <section id={id} className="surface-card rounded-2xl p-5" aria-label="Portfolio health">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold tracking-tight text-main">Portfolio health</h2>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--accent-text)] transition hover:bg-[var(--bg-hover)]"
            >
              Retry
            </button>
          )}
        </div>
        <p className="mt-2 text-[11px] leading-relaxed text-sub">
          Portfolio health could not be loaded right now.
        </p>
      </section>
    );
  }

  const counts = health.counts;

  return (
    <section id={id} className="surface-card min-w-0 rounded-2xl p-4 sm:p-5" aria-label="Portfolio health">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-main">Portfolio health</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-sub">
            {counts.red} red · {counts.watch} watchouts · {counts.green} positive across{" "}
            {health.coverage.equityHoldings} equity holdings
          </p>
        </div>
        {onViewAll && (
          <button
            type="button"
            onClick={onViewAll}
            className="shrink-0 text-[11px] font-medium text-sub transition hover:text-main"
          >
            View all →
          </button>
        )}
      </div>

      {variant === "compact" ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-1" role="group" aria-label="Flag bucket">
            {TABS.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  aria-pressed={active}
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                    active ? TONE[t.id].pill : "text-sub hover:bg-[var(--bg-hover)] hover:text-main"
                  }`}
                >
                  {t.label}
                  <span className={`money text-[10px] ${active ? "opacity-70" : "text-dim"}`}>
                    {counts[t.id]}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-2 divide-y divide-[var(--border-hairline)]">
            {health[tab].length === 0 ? (
              <p className="py-6 text-center text-[11px] leading-relaxed text-dim">
                {health.emptyState ?? `No ${TONE[tab].label.toLowerCase()} in this portfolio.`}
              </p>
            ) : (
              health[tab].slice(0, 5).map((flag) => <HealthRow key={flag.id} flag={flag} onOpen={onOpen} />)
            )}
          </div>

          {health[tab].length > 5 && (
            <button
              type="button"
              onClick={onViewAll}
              className="mt-2 w-full rounded-lg py-1.5 text-[11px] font-medium text-sub transition hover:bg-[var(--bg-hover)] hover:text-main"
            >
              +{health[tab].length - 5} more {TONE[tab].label.toLowerCase()}
              {onViewAll ? " · view all" : ""}
            </button>
          )}
        </>
      ) : (
        <div className="mt-4 space-y-5">
          {TABS.map((t) => (
            <div key={t.id} className="min-w-0">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-sub">
                  <span className={`h-1.5 w-1.5 rounded-full ${TONE[t.id].dot}`} aria-hidden />
                  {t.label}
                </h3>
                <span className="money text-[10px] text-dim">{counts[t.id]}</span>
              </div>
              {health[t.id].length === 0 ? (
                <p className="mt-2 text-[11px] leading-relaxed text-dim">
                  {health.emptyState ?? `No ${TONE[t.id].label.toLowerCase()} in this portfolio.`}
                </p>
              ) : (
                <div className="mt-1 divide-y divide-[var(--border-hairline)]">
                  {health[t.id].slice(0, 6).map((flag) => (
                    <HealthRow key={flag.id} flag={flag} onOpen={onOpen} />
                  ))}
                  {health[t.id].length > 6 && (
                    <details className="group min-w-0">
                      <summary className="cursor-pointer list-none rounded-lg px-2.5 py-2 text-[11px] font-medium text-sub transition hover:bg-[var(--bg-hover)] hover:text-main">
                        Show {health[t.id].length - 6} more {TONE[t.id].label.toLowerCase()}
                      </summary>
                      <div className="divide-y divide-[var(--border-hairline)]">
                        {health[t.id].slice(6).map((flag) => (
                          <HealthRow key={flag.id} flag={flag} onOpen={onOpen} />
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )}
            </div>
          ))}
          <p className="text-[10px] leading-relaxed text-dim">
            Classified from quote-verified concall bullets, the audited promise ledger, cached fundamentals, Reg-32
            filings and the exchange surveillance list.
            {health.coverage.unindexed.length > 0 &&
              ` ${health.coverage.unindexed.length} holding${
                health.coverage.unindexed.length === 1 ? " has" : "s have"
              } no indexed transcript yet (${health.coverage.unindexed.slice(0, 5).join(", ")}${
                health.coverage.unindexed.length > 5 ? "…" : ""
              }).`}
          </p>
        </div>
      )}
    </section>
  );
}
