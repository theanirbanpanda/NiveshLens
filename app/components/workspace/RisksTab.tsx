"use client";

import type { ContagionResult } from "@/lib/contagionEngine";
import type { RiskReport } from "@/lib/types";
import type { FlagsResponse } from "@/lib/uiTypes";
import { ContagionPanel } from "../ContagionPanel";
import { money } from "../ui";

/**
 * Hidden risks: true economic exposure, macro shocks, shared quote-verified
 * red flags and the promoter radar. Weighted P/E deliberately lives in the
 * overview strip only, so this view never repeats a number the user just read.
 */
export function RisksTab({
  contagion,
  loading,
  error,
  flags,
  flagsLoading,
  promoterRadar,
  onOpen,
}: {
  contagion: ContagionResult | null;
  loading: boolean;
  error: string | null;
  flags: FlagsResponse | null;
  flagsLoading: boolean;
  promoterRadar: RiskReport["promoterRadar"];
  onOpen: (ticker: string) => void;
}) {
  const themes = flags?.themes ?? [];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-main">Real exposures behind your broker tags</h1>
        <p className="mt-1 text-sm text-sub">
          Sector labels hide shared dependencies. This view groups holdings by what actually moves them and stress-tests
          the cluster.
        </p>
      </div>

      {error && (
        <p className="break-words rounded-xl border border-[var(--amber-edge)] bg-[var(--amber-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--amber-text)]">
          {error}
        </p>
      )}

      <section className="surface-card rounded-2xl p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-main">Contagion &amp; hidden exposure</h2>
        <p className="mt-0.5 text-xs text-dim">Clusters, cross-sector linkages and scenario shocks.</p>
        <div className="mt-3">
          <ContagionPanel data={contagion} loading={loading} />
        </div>
      </section>

      <section className="surface-card rounded-2xl p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-main">Shared red flags &amp; promoter radar</h2>
        <p className="mt-0.5 text-xs text-dim">A theme appears only when a verified filing quote supports it.</p>

        {flagsLoading && !flags ? (
          <div className="mt-3 space-y-2" aria-label="Loading shared risks">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-14 animate-pulse rounded-xl bg-[var(--bg-subtle)]" />
            ))}
          </div>
        ) : themes.length === 0 ? (
          <p className="mt-3 text-[11px] leading-relaxed text-dim">
            No shared, quote-verified red flag is cached for these holdings yet.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {themes.slice(0, 3).map((theme) => (
              <li key={theme.id} className="surface-subtle min-w-0 rounded-xl px-3 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="min-w-0 break-words text-[11px] font-semibold text-main">
                    {theme.label}
                    <span className="ml-1.5 rounded-full bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-normal text-sub">
                      {theme.shared ? "shared" : "single stock"}
                    </span>
                  </p>
                  <span className="money shrink-0 text-[11px] font-medium text-[var(--amber-text)]">
                    {money.format(theme.exposureInr)} · {theme.exposurePct}%
                  </span>
                </div>
                <p className="mt-0.5 break-words text-[10px] leading-relaxed text-dim">
                  {theme.stockCount} holding{theme.stockCount === 1 ? "" : "s"} ·{" "}
                  {theme.stocks.map((s) => s.ticker).join(", ")} · {theme.shareOfEquityPct}% of equity
                </p>
                {theme.stocks[0] && (
                  <details className="mt-1.5 text-[11px]">
                    <summary className="cursor-pointer text-sub">
                      [{theme.stocks[0].ticker} · Page {theme.stocks[0].pageNumber}] {theme.stocks[0].headline}
                    </summary>
                    <p className="mt-1 break-words text-sub">{theme.stocks[0].claim}</p>
                    <blockquote className="mt-1 break-words border-l border-[var(--border-hairline)] pl-2 italic text-dim">
                      “{theme.stocks[0].quote}”
                    </blockquote>
                    <button
                      onClick={() => onOpen(theme.stocks[0].ticker)}
                      className="btn-ghost mt-1.5 min-h-8 rounded-lg px-2.5 py-1 text-[10px] font-medium"
                    >
                      Open {theme.stocks[0].ticker} brief
                    </button>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 border-t border-[var(--border-hairline)] pt-3">
          <p className="text-[11px] font-semibold text-sub">Promoter holding</p>
          {promoterRadar.length === 0 ? (
            <p className="mt-1 text-[11px] leading-relaxed text-dim">
              No promoter shareholding data is cached for these holdings yet.
            </p>
          ) : (
            <ul className="mt-1.5 space-y-1.5">
              {promoterRadar.slice(0, 4).map((p) => (
                <li key={p.symbol} className="flex min-w-0 items-start gap-2 text-[11px] leading-relaxed text-sub">
                  <span
                    className={`mt-0.5 shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                      p.severity === "high"
                        ? "tint-rose"
                        : p.severity === "watch"
                          ? "tint-amber"
                          : "tint-neutral"
                    }`}
                  >
                    {p.severity}
                  </span>
                  <span className="min-w-0 break-words">{p.message}</span>
                </li>
              ))}
            </ul>
          )}
          {flags?.promoter && flags.promoter.length > 0 && (
            <div className="mt-2 rounded-xl bg-[var(--amber-bg)] px-3 py-2">
              <p className="text-[10px] font-medium uppercase tracking-wide text-[var(--amber-text)]">
                Promoter selling or pledge flagged
              </p>
              <ul className="mt-1 space-y-1">
                {flags.promoter.map((p) => (
                  <li key={p.ticker} className="break-words text-[11px] leading-relaxed text-sub">
                    {p.message} ({money.format(p.exposureInr ?? 0)} exposure)
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
