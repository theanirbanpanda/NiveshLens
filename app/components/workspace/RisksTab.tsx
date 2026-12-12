"use client";

import type { ContagionResult } from "@/lib/contagionEngine";
import type { RiskReport } from "@/lib/types";
import type { FlagsResponse } from "@/lib/uiTypes";
import { ContagionPanel } from "../ContagionPanel";
import { money } from "../ui";

/**
 * Hidden risks tab: true economic exposure, macro shocks, shared quote-verified
 * red flags and the promoter radar. Weighted P/E deliberately lives in the KPI
 * strip only, so this tab never repeats a number the user just read.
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
    <div className="space-y-4">
      {error && (
        <p className="break-words rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
          {error}
        </p>
      )}

      <section className="rounded-2xl border border-white/10 bg-[#121821] p-3.5 sm:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Contagion &amp; hidden exposure X-ray
          </h2>
          <span className="text-[10px] text-slate-500">
            {loading ? "Mapping clusters…" : "Zero LLM · deterministic graph"}
          </span>
        </div>
        <div className="mt-2">
          <ContagionPanel data={contagion} loading={loading} />
        </div>
      </section>

      <section className="rounded-2xl border border-white/10 bg-[#121821] p-3.5 sm:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Shared red flags &amp; promoter radar
          </h2>
          <span className="money text-[10px] text-slate-500">
            {flags ? `${flags.coverage.indexed}/${flags.coverage.equityHoldings} indexed` : "Aggregating…"}
          </span>
        </div>

        {flagsLoading && !flags ? (
          <div className="mt-2 space-y-2" aria-label="Loading shared risks">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-14 animate-pulse rounded-xl bg-white/5" />
            ))}
          </div>
        ) : themes.length === 0 ? (
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            No shared, quote-verified red flag is cached for these holdings yet. A theme appears only when a
            verified filing quote supports it.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {themes.slice(0, 3).map((theme) => (
              <li key={theme.id} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="min-w-0 break-words text-[11px] font-semibold text-slate-200">
                    {theme.label}
                    <span className="ml-1.5 rounded bg-white/5 px-1.5 py-0.5 text-[10px] font-normal text-slate-400">
                      {theme.shared ? "shared" : "single stock"}
                    </span>
                  </p>
                  <span className="money shrink-0 text-[11px] text-amber-300">
                    {money.format(theme.exposureInr)} · {theme.exposurePct}%
                  </span>
                </div>
                <p className="mt-0.5 break-words text-[10px] leading-relaxed text-slate-500">
                  {theme.stockCount} holding{theme.stockCount === 1 ? "" : "s"} ·{" "}
                  {theme.stocks.map((s) => s.ticker).join(", ")} · {theme.shareOfEquityPct}% of equity
                </p>
                {theme.stocks[0] && (
                  <details className="mt-1.5 text-[11px]">
                    <summary className="cursor-pointer text-emerald-400">
                      [{theme.stocks[0].ticker} · Page {theme.stocks[0].pageNumber}] {theme.stocks[0].headline}
                    </summary>
                    <p className="mt-1 break-words text-slate-400">{theme.stocks[0].claim}</p>
                    <blockquote className="mt-1 break-words border-l-2 border-emerald-400/30 pl-2 italic text-slate-500">
                      “{theme.stocks[0].quote}”
                    </blockquote>
                    <button
                      onClick={() => onOpen(theme.stocks[0].ticker)}
                      className="mt-1.5 min-h-8 rounded-lg border border-white/10 px-2.5 py-1 text-[10px] font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300"
                    >
                      Open {theme.stocks[0].ticker} brief
                    </button>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="mt-3 border-t border-white/10 pt-3">
          <p className="text-[11px] font-semibold text-slate-300">Promoter holding</p>
          {promoterRadar.length === 0 ? (
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              No promoter shareholding data is cached for these holdings yet.
            </p>
          ) : (
            <ul className="mt-1 space-y-1.5">
              {promoterRadar.slice(0, 4).map((p) => (
                <li key={p.symbol} className="flex min-w-0 items-start gap-2 text-[11px] leading-relaxed text-slate-400">
                  <span
                    className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                      p.severity === "high"
                        ? "bg-rose-400/10 text-rose-300"
                        : p.severity === "watch"
                          ? "bg-amber-400/10 text-amber-300"
                          : "bg-white/5 text-slate-400"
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
            <div className="mt-2 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] px-3 py-2">
              <p className="text-[10px] font-medium uppercase tracking-wide text-amber-300">
                Promoter selling or pledge flagged
              </p>
              <ul className="mt-1 space-y-1">
                {flags.promoter.map((p) => (
                  <li key={p.ticker} className="break-words text-[11px] leading-relaxed text-slate-400">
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
