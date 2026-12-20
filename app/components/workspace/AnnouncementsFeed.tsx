"use client";

import { useMemo, useState } from "react";
import type { AnnouncementSentiment, PortfolioAnnouncement } from "@/lib/uiTypes";
import type { AnnouncementsState } from "./useAnnouncements";
import { Chevron, Eyebrow, countWord, pluralize } from "./editorial";

const DOT: Record<AnnouncementSentiment, string> = {
  negative: "bg-[var(--rose-text)]",
  positive: "bg-[var(--emerald-text)]",
  neutral: "bg-[var(--text-muted)]",
};

const SENTIMENT_LABEL: Record<AnnouncementSentiment, string> = {
  negative: "Negative",
  positive: "Positive",
  neutral: "Neutral",
};

const FILTERS: Array<{ id: "all" | AnnouncementSentiment; label: string }> = [
  { id: "all", label: "All" },
  { id: "negative", label: "Negative" },
  { id: "positive", label: "Positive" },
  { id: "neutral", label: "Neutral" },
];

const TIMEFRAMES = [
  { id: 7, label: "Last 7 days" },
  { id: 30, label: "Last 30 days" },
  { id: 90, label: "Last 90 days" },
] as const;

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Math.max(0, Date.now() - then);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 60) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.max(2, Math.round(days / 30));
  return `${months} months ago`;
}

function absoluteTime(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Red first, then green, then grey; newest first inside each band. */
function byMateriality(a: PortfolioAnnouncement, b: PortfolioAnnouncement): number {
  if (b.score !== a.score) return b.score - a.score;
  return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
}

function Megaphone() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-3.5 w-3.5 shrink-0" aria-hidden>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M3 11v2a1 1 0 001 1h2l5 4V6L6 10H4a1 1 0 00-1 1zm14-3.5a6 6 0 010 9M14 9a3 3 0 010 6"
      />
    </svg>
  );
}

function SentimentDot({ sentiment }: { sentiment: AnnouncementSentiment }) {
  return (
    <span
      role="img"
      aria-label={`${SENTIMENT_LABEL[sentiment]} disclosure`}
      title={`${SENTIMENT_LABEL[sentiment]} disclosure`}
      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[sentiment]}`}
    />
  );
}

function FilingRow({
  item,
  onAsk,
}: {
  item: PortfolioAnnouncement;
  onAsk: (item: PortfolioAnnouncement) => void;
}) {
  return (
    <details className="group min-w-0">
      <summary className="flex cursor-pointer list-none items-start gap-3 py-3">
        <SentimentDot sentiment={item.sentiment} />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-[13px] font-medium leading-snug text-main">{item.headline}</span>
          <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] leading-relaxed text-dim">
            <span className="font-semibold uppercase tracking-wide text-sub">{item.ticker}</span>
            {item.company && item.company.toUpperCase() !== item.ticker.toUpperCase() && (
              <>
                <span aria-hidden>·</span>
                <span className="break-words">{item.company}</span>
              </>
            )}
            <span aria-hidden>·</span>
            <span>{item.category}</span>
            <span aria-hidden>·</span>
            <span>{item.source}</span>
            <span aria-hidden>·</span>
            <time dateTime={item.publishedAt} title={absoluteTime(item.publishedAt)}>
              {relativeTime(item.publishedAt)}
            </time>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2 pt-0.5">
          <span className="hidden text-right sm:block">
            <span className="block text-[9px] font-semibold uppercase tracking-[0.12em] text-dim">Signal</span>
            <span className="money block text-[12px] font-medium text-sub">{item.score}</span>
          </span>
          <Chevron />
        </span>
      </summary>
      <div className="mb-1 ml-[18px] border-l border-[var(--border-hairline)] pl-3.5">
        <p className="break-words text-[11.5px] leading-relaxed text-sub">{item.summary}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3 pb-2 text-[10.5px]">
          {item.pdfUrl ? (
            <a
              href={item.pdfUrl}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-sub underline-offset-2 transition hover:text-main hover:underline"
            >
              Official PDF ↗
            </a>
          ) : (
            <span className="text-dim">No attachment filed</span>
          )}
          <button
            type="button"
            onClick={() => onAsk(item)}
            className="font-medium text-[var(--emerald-text)] underline-offset-2 transition hover:underline"
          >
            Ask AI →
          </button>
          <span className="ml-auto text-[10px] text-dim">{absoluteTime(item.publishedAt)}</span>
        </div>
      </div>
    </details>
  );
}

function Skeletons({ rows = 5 }: { rows?: number }) {
  return (
    <div className="divide-y divide-[var(--border-hairline)]" aria-hidden>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-start gap-3 py-3.5">
          <div className="mt-1.5 h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--bg-subtle)]" />
          <div className="min-w-0 flex-1">
            <div className="h-3.5 w-2/3 animate-pulse rounded bg-[var(--bg-subtle)]" />
            <div className="mt-2 h-2.5 w-1/3 animate-pulse rounded bg-[var(--bg-subtle)]" />
          </div>
          <div className="h-3 w-8 animate-pulse rounded bg-[var(--bg-subtle)]" />
        </div>
      ))}
    </div>
  );
}

/**
 * Full, filterable exchange-disclosure feed. Every row is a real BSE filing
 * (or a stored filing when BSE could not be reached) with a link to the primary
 * PDF. There is no placeholder text and no generated announcement.
 */
export function AnnouncementsFeed({
  state,
  holdings,
  onAsk,
}: {
  state: AnnouncementsState;
  holdings: Array<{ symbol: string; isEtf?: boolean }>;
  onAsk: (item: PortfolioAnnouncement) => void;
}) {
  const { data, loading, error, days, setDays, retry } = state;
  const [sentiment, setSentiment] = useState<"all" | AnnouncementSentiment>("all");
  const [ticker, setTicker] = useState("all");
  const [showAll, setShowAll] = useState(false);

  const tickers = useMemo(() => {
    const set = new Set<string>();
    for (const h of holdings) {
      if (!h.isEtf) set.add(h.symbol.toUpperCase());
    }
    for (const item of data?.announcements ?? []) set.add(item.ticker.toUpperCase());
    return [...set].sort();
  }, [holdings, data]);

  const items = useMemo(() => {
    const all = data?.announcements ?? [];
    return all
      .filter((item) => (sentiment === "all" ? true : item.sentiment === sentiment))
      .filter((item) => (ticker === "all" ? true : item.ticker.toUpperCase() === ticker))
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  }, [data, sentiment, ticker]);

  const activeFilters = sentiment !== "all" || ticker !== "all";
  const allItems = data?.announcements ?? [];
  const materialItems = items.filter((item) => item.sentiment !== "neutral" || item.score > 20);
  const preview = activeFilters || showAll ? items : (materialItems.length > 0 ? materialItems : items).slice(0, 5);
  const counts = data?.meta.counts;

  const heading = activeFilters
    ? `${items.length} matching ${pluralize(items.length, "filing")}`
    : showAll
      ? `All ${items.length} ${pluralize(items.length, "filing")}`
      : materialItems.length > 0
        ? `${countWord(Math.min(materialItems.length, 5))} ${materialItems.length === 1 ? "filing that matters" : "filings that matter"}`
        : `${countWord(Math.min(items.length, 5))} recent ${pluralize(Math.min(items.length, 5), "filing")}`;

  const hiddenCount = !activeFilters && !showAll ? Math.max(0, items.length - preview.length) : 0;

  return (
    <section
      id="management-filings"
      className="surface-card min-w-0 rounded-2xl p-4 sm:p-5"
      aria-label="Exchange filings"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Eyebrow>Exchange filings · {days} days</Eyebrow>
          <h2 className="mt-1 text-base font-semibold tracking-tight text-main">{heading}</h2>
        </div>
        {data && (
          <p className="max-w-md text-right text-[10.5px] leading-relaxed text-dim sm:text-[11px]">
            {data.announcements.length} {pluralize(data.announcements.length, "filing")} for your holdings ·{" "}
            {data.meta.counts.negative} negative · {data.meta.counts.positive} positive · {data.meta.counts.neutral}{" "}
            routine
          </p>
        )}
      </div>

      {loading && !data ? (
        <p className="mt-1 text-[11px] leading-relaxed text-sub">
          Loading official exchange filings for these holdings…
        </p>
      ) : null}

      <div className="mt-3 flex flex-col gap-2 border-b border-[var(--border-hairline)] pb-3 sm:flex-row sm:flex-wrap sm:items-center">
        <label className="sr-only" htmlFor="announcement-days">
          Timeframe
        </label>
        <select
          id="announcement-days"
          value={days}
          onChange={(e) => {
            setDays(Number(e.target.value) as 7 | 30 | 90);
            setShowAll(false);
          }}
          className="input-clean min-h-8 rounded-lg px-2 py-1 text-[11px] font-medium"
        >
          {TIMEFRAMES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by sentiment">
          {FILTERS.map((f) => {
            const count = counts
              ? f.id === "all"
                ? data?.announcements.length
                : counts[f.id]
              : undefined;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => {
                  setSentiment(f.id);
                  setShowAll(false);
                }}
                aria-pressed={sentiment === f.id}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  sentiment === f.id ? "tint-neutral" : "text-sub hover:bg-[var(--bg-hover)] hover:text-main"
                }`}
              >
                {f.id !== "all" && <span className={`h-1.5 w-1.5 rounded-full ${DOT[f.id]}`} aria-hidden />}
                {f.label}
                {count !== undefined && <span className="money text-[10px] opacity-65">{count}</span>}
              </button>
            );
          })}
        </div>

        <label className="sr-only" htmlFor="announcement-ticker">
          Stock
        </label>
        <select
          id="announcement-ticker"
          value={ticker}
          onChange={(e) => {
            setTicker(e.target.value);
            setShowAll(false);
          }}
          className="input-clean min-h-8 rounded-lg px-2 py-1 text-[11px] font-medium sm:ml-auto"
        >
          <option value="all">All holdings</option>
          {tickers.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>

      <div className="mt-1">
        {loading && !data ? (
          <Skeletons />
        ) : error && !data ? (
          <div className="my-3 rounded-xl border border-[var(--rose-edge)] bg-[var(--rose-bg)] px-4 py-5 text-center">
            <p className="text-xs font-medium text-[var(--rose-text)]">The exchange feed could not be loaded.</p>
            <p className="mt-1 break-words text-[11px] leading-relaxed text-sub">{error}</p>
            <button
              type="button"
              onClick={retry}
              className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] font-medium text-main transition hover:bg-[var(--bg-hover)]"
            >
              Retry
            </button>
          </div>
        ) : preview.length === 0 ? (
          <div className="my-3 rounded-xl bg-[var(--bg-subtle)] px-4 py-8 text-center">
            <p className="text-xs leading-relaxed text-sub">
              {activeFilters
                ? "No filing matches these filters. Clear the sentiment or stock filter."
                : data?.meta.emptyState ?? "No corporate announcements were filed in this window."}
            </p>
            {activeFilters ? (
              <button
                type="button"
                onClick={() => {
                  setSentiment("all");
                  setTicker("all");
                  setShowAll(false);
                }}
                className="mt-2 text-[11px] font-medium text-[var(--emerald-text)] hover:underline"
              >
                Clear filters
              </button>
            ) : (
              <button
                type="button"
                onClick={retry}
                className="mt-2 text-[11px] font-medium text-[var(--emerald-text)] hover:underline"
              >
                Retry
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-hairline)]">
            {preview.map((item) => (
              <FilingRow key={item.id} item={item} onAsk={onAsk} />
            ))}
          </div>
        )}
      </div>

      {!loading && !error && preview.length > 0 && (
        <div className="mt-1 border-t border-[var(--border-hairline)] pt-2">
          {!activeFilters && hiddenCount > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sub transition hover:text-main"
            >
              Show {showAll ? "" : "the "}
              {hiddenCount} other recent {pluralize(hiddenCount, "filing")}
              <span aria-hidden>↓</span>
            </button>
          )}
          {!activeFilters && showAll && allItems.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAll(false)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sub transition hover:text-main"
            >
              Show fewer
              <span aria-hidden>↑</span>
            </button>
          )}
          {activeFilters && items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSentiment("all");
                setTicker("all");
              }}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sub transition hover:text-main"
            >
              Clear filters
            </button>
          )}
        </div>
      )}

      {data && (data.meta.storedFallbacks.length > 0 || data.meta.failed.length > 0) && (
        <p className="mt-3 text-[10px] leading-relaxed text-dim">
          {data.meta.storedFallbacks.length > 0 &&
            `${data.meta.storedFallbacks.length} holding${
              data.meta.storedFallbacks.length === 1 ? "" : "s"
            } fell back to filings already stored at ingest.`}
          {data.meta.storedFallbacks.length > 0 && data.meta.failed.length > 0 && " "}
          {data.meta.failed.length > 0 &&
            `${data.meta.failed.length} holding${
              data.meta.failed.length === 1 ? "" : "s"
            } could not be read from BSE just now (${data.meta.failed[0].reason}).`}
        </p>
      )}

      <p className="mt-3 border-t border-[var(--border-hairline)] pt-3 text-[10px] leading-relaxed text-dim">
        Signal scores how much an exchange filing could change the business picture; it is not a price call. Open a
        filing to read its factual summary and the linked exchange PDF.
      </p>
    </section>
  );
}

/**
 * Overview-sized version: the three most material filings, red dots first, with
 * a single jump to the full feed. It never takes over the first screen.
 */
export function AnnouncementsPreview({
  state,
  onViewAll,
  onAsk,
}: {
  state: AnnouncementsState;
  onViewAll: () => void;
  onAsk: (item: PortfolioAnnouncement) => void;
}) {
  const { data, loading, error, retry } = state;
  const items = useMemo(() => [...(data?.announcements ?? [])].sort(byMateriality).slice(0, 3), [data]);

  return (
    <section className="surface-card min-w-0 rounded-2xl p-4 sm:p-5" aria-label="Recent announcements">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-main">Recent announcements</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-sub">
            Exchange filings for your holdings, most material first.
          </p>
        </div>
        <button
          type="button"
          onClick={onViewAll}
          className="shrink-0 text-[11px] font-medium text-sub transition hover:text-main"
        >
          View all →
        </button>
      </div>

      <div className="mt-3">
        {loading && !data ? (
          <div className="grid gap-3 md:grid-cols-3" aria-hidden>
            {[0, 1, 2].map((i) => (
              <div key={i} className="rounded-xl bg-[var(--bg-subtle)] p-3">
                <div className="h-2.5 w-24 animate-pulse rounded bg-[var(--bg-surface)]" />
                <div className="mt-2 h-3.5 w-3/4 animate-pulse rounded bg-[var(--bg-surface)]" />
                <div className="mt-1.5 h-2.5 w-full animate-pulse rounded bg-[var(--bg-surface)]" />
              </div>
            ))}
          </div>
        ) : error && !data ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-subtle)] px-3 py-3">
            <p className="text-[11px] leading-relaxed text-sub">
              The exchange feed could not be loaded. Nothing is filled in with placeholder filings.
            </p>
            <button
              type="button"
              onClick={retry}
              className="shrink-0 text-[11px] font-medium text-[var(--emerald-text)] hover:underline"
            >
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <p className="rounded-xl bg-[var(--bg-subtle)] px-3 py-5 text-center text-[11px] leading-relaxed text-sub">
            {data?.meta.emptyState ?? `No corporate announcements were filed in the last ${state.days} days.`}
          </p>
        ) : (
          <div className="grid gap-3 md:grid-cols-3">
            {items.map((item) => (
              <article key={item.id} className="min-w-0 rounded-xl bg-[var(--bg-subtle)] p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[9.5px] text-dim">
                    <Megaphone />
                    <span className="font-medium text-sub">{item.category}</span>
                    <span aria-hidden>·</span>
                    <time dateTime={item.publishedAt} title={absoluteTime(item.publishedAt)}>
                      {relativeTime(item.publishedAt)}
                    </time>
                    <span className="font-semibold uppercase tracking-wider">{item.ticker}</span>
                  </div>
                  <SentimentDot sentiment={item.sentiment} />
                </div>
                <h3 className="mt-1.5 break-words text-[12.5px] font-semibold leading-snug text-main">
                  {item.headline}
                </h3>
                <p className="mt-1 line-clamp-2 break-words text-[11px] leading-relaxed text-sub">{item.summary}</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  {item.pdfUrl ? (
                    <a
                      href={item.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[10px] font-medium text-sub underline-offset-2 hover:text-main hover:underline"
                    >
                      Official PDF ↗
                    </a>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    onClick={() => onAsk(item)}
                    className="text-[10px] font-medium text-[var(--emerald-text)] hover:underline"
                  >
                    Ask AI →
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
