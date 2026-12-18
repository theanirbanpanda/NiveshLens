"use client";

import { useState, type ReactNode } from "react";
import type { ContagionResult } from "@/lib/contagionEngine";
import type { RiskReport } from "@/lib/types";
import type { FlagsResponse } from "@/lib/uiTypes";
import { ContagionPanel } from "../ContagionPanel";
import { TickerAvatar } from "./TickerAvatar";
import { money } from "../ui";

type SubView = "clusters" | "shocks" | "filings";
type FilingFilter = "all" | "shared" | "single";

const pct1 = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const pct2 = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const pctFree = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const intFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const PROMOTER_PREVIEW = 6;

const TONE_CLASS: Record<"emerald" | "rose" | "amber" | "neutral", string> = {
  emerald: "tint-emerald",
  rose: "tint-rose",
  amber: "tint-amber",
  neutral: "tint-neutral",
};

function signedMoney(value: number): string {
  const abs = money.format(Math.abs(value));
  if (value < 0) return `−${abs}`;
  if (value > 0) return `+${abs}`;
  return abs;
}

function signedPct(value: number, digits: 1 | 2 = 2): string {
  const text = digits === 1 ? pct1.format(Math.abs(value)) : pct2.format(Math.abs(value));
  if (value < 0) return `−${text}%`;
  if (value > 0) return `+${text}%`;
  return `${text}%`;
}

function trendFor(changeBps: number | null): {
  label: string;
  tone: "emerald" | "rose" | "neutral";
} {
  if (changeBps === null) return { label: "No 4Q trend", tone: "neutral" };
  if (changeBps > 0) return { label: `+${intFmt.format(changeBps)} bps`, tone: "emerald" };
  if (changeBps < 0) {
    return { label: `−${intFmt.format(Math.abs(changeBps))} bps`, tone: "rose" };
  }
  return { label: "Flat 4Q", tone: "neutral" };
}

function pledgeFor(pledgePct: number | null): {
  label: string;
  tone: "emerald" | "rose";
} {
  if (pledgePct !== null && pledgePct > 0) {
    return { label: `${pctFree.format(pledgePct)}% pledged`, tone: "rose" };
  }
  return { label: "No pledge", tone: "emerald" };
}

function VerdictCard({
  label,
  cta,
  onClick,
  value,
  secondary,
  description,
  valueColor,
}: {
  label: string;
  cta: string;
  onClick: () => void;
  value: string;
  secondary?: string;
  description: ReactNode;
  valueColor?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="surface-card card-lift group min-w-0 space-y-2.5 rounded-2xl p-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-dim">
          {label}
        </span>
        <span className="text-[11px] text-dim transition group-hover:text-main">{cta}</span>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
        <span
          className="money text-2xl font-bold"
          style={valueColor ? { color: valueColor } : undefined}
        >
          {value}
        </span>
        {secondary && <span className="money text-xs font-medium text-sub">{secondary}</span>}
      </div>
      <p className="text-xs leading-relaxed text-sub">{description}</p>
    </button>
  );
}

/**
 * Hidden risks: true economic exposure, macro stress tests, shared
 * quote-verified red flags and the promoter holding radar. Every number is
 * rendered from the diagnostics, flags and promoter props; nothing is mocked.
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
  const [subView, setSubView] = useState<SubView>("clusters");
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null);
  const [filingFilter, setFilingFilter] = useState<FilingFilter>("all");
  const [showAllPromoters, setShowAllPromoters] = useState(false);

  const themes = flags?.themes ?? [];
  const sharedThemes = themes.filter((theme) => theme.shared);
  const singleThemes = themes.filter((theme) => !theme.shared);
  const filteredThemes = themes.filter((theme) =>
    filingFilter === "all" ? true : filingFilter === "shared" ? theme.shared : !theme.shared,
  );

  const sharedAffected = new Map<string, number>();
  for (const theme of sharedThemes) {
    for (const stock of theme.stocks) {
      const previous = sharedAffected.get(stock.ticker);
      if (previous === undefined || stock.exposureInr > previous) {
        sharedAffected.set(stock.ticker, stock.exposureInr);
      }
    }
  }
  const sharedExposure =
    sharedAffected.size > 0
      ? [...sharedAffected.values()].reduce((sum, value) => sum + value, 0)
      : sharedThemes.reduce((sum, theme) => sum + theme.exposureInr, 0);

  const clusters = contagion?.clusters ?? [];
  const topCluster = clusters[0] ?? null;
  const sortedScenarios = [...(contagion?.scenarios ?? [])].sort(
    (a, b) => a.impactInr - b.impactInr,
  );
  const worstScenario = sortedScenarios.find((s) => s.impactInr < 0) ?? sortedScenarios[0] ?? null;

  const promoterRows = [...promoterRadar].sort((a, b) => b.latestPct - a.latestPct);
  const visiblePromoters = showAllPromoters
    ? promoterRows
    : promoterRows.slice(0, PROMOTER_PREVIEW);
  const pledgedCount = promoterRows.filter((p) => (p.pledgePct ?? 0) > 0).length;

  const filingPending = flagsLoading && !flags;
  const tabs: Array<{ id: SubView; label: string; count: number | null }> = [
    {
      id: "clusters",
      label: "Hidden Clusters",
      count: contagion ? contagion.clusters.length : null,
    },
    {
      id: "shocks",
      label: "Macro Stress Tests",
      count: contagion ? contagion.scenarios.length : null,
    },
    {
      id: "filings",
      label: "Filing Risks & Promoters",
      count: flags ? themes.length : null,
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-main">Hidden Risks</h1>
          <p className="mt-1 text-sm text-sub">
            Real economic bets behind your broker&apos;s sector labels.
          </p>
        </div>
        {flags && (
          <div className="money text-xs text-dim">
            {intFmt.format(flags.totals.holdings)} holding
            {flags.totals.holdings === 1 ? "" : "s"}
          </div>
        )}
      </div>

      {error && (
        <p className="break-words rounded-xl border border-[var(--amber-edge)] bg-[var(--amber-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--amber-text)]">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <VerdictCard
          label="Top Hidden Cluster"
          cta="Inspect →"
          onClick={() => {
            setSubView("clusters");
            if (topCluster) setSelectedClusterId(topCluster.factorId);
          }}
          value={topCluster ? `${pct1.format(topCluster.exposurePct)}%` : "—"}
          valueColor={
            topCluster
              ? topCluster.exposurePct >= 30
                ? "var(--amber-text)"
                : "var(--text-primary)"
              : undefined
          }
          secondary={topCluster ? money.format(topCluster.exposureInr) : undefined}
          description={
            topCluster ? (
              <>
                <span className="font-medium text-main">{topCluster.label}</span> across{" "}
                {topCluster.stockCount} {topCluster.stockCount === 1 ? "holding" : "holdings"}
              </>
            ) : loading ? (
              "Mapping economic exposures…"
            ) : (
              "No mapped cluster yet."
            )
          }
        />

        <VerdictCard
          label="Worst Macro Shock"
          cta="Simulate →"
          onClick={() => {
            setSubView("shocks");
            if (worstScenario) setSelectedScenarioId(worstScenario.id);
          }}
          value={worstScenario ? signedMoney(worstScenario.impactInr) : "—"}
          valueColor={
            worstScenario
              ? worstScenario.impactInr < 0
                ? "var(--rose-text)"
                : worstScenario.impactInr > 0
                  ? "var(--emerald-text)"
                  : undefined
              : undefined
          }
          secondary={
            worstScenario
              ? `${signedPct(worstScenario.impactPctOfPortfolio, 2)} of portfolio`
              : undefined
          }
          description={
            worstScenario ? (
              <>
                <span className="font-medium text-main">{worstScenario.label}</span> ·{" "}
                {worstScenario.affected.length}{" "}
                {worstScenario.affected.length === 1 ? "holding" : "holdings"}
              </>
            ) : loading ? (
              "Running stress tests…"
            ) : (
              "No stress test is mapped yet."
            )
          }
        />

        <VerdictCard
          label="Shared Filing Risks"
          cta="Quotes →"
          onClick={() => setSubView("filings")}
          value={filingPending ? "…" : String(sharedThemes.length)}
          secondary={
            filingPending
              ? undefined
              : sharedThemes.length > 0
                ? `${sharedThemes.length === 1 ? "shared theme" : "shared themes"} · ${money.format(sharedExposure)}`
                : "shared themes"
          }
          description={
            filingPending ? (
              "Loading filing risk themes…"
            ) : sharedThemes.length > 0 ? (
              <>
                <span className="font-medium text-main">{sharedThemes[0].label}</span>
                {sharedThemes.length > 1 ? ` +${sharedThemes.length - 1} more` : ""} ·{" "}
                {sharedAffected.size} {sharedAffected.size === 1 ? "holding" : "holdings"}{" "}
                affected
              </>
            ) : (
              "No shared filing risk flagged yet."
            )
          }
        />
      </div>

      <div
        role="tablist"
        aria-label="Hidden risks views"
        className="surface-card inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl p-1"
      >
        {tabs.map((tab) => {
          const active = subView === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubView(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                active
                  ? "surface-subtle font-semibold text-main"
                  : "font-medium text-sub hover:bg-[var(--bg-hover)] hover:text-main"
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== null && (
                <span
                  className={`money rounded-md px-1.5 py-0.5 text-[10px] ${
                    active ? "surface-card text-sub" : "surface-subtle text-dim"
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {subView === "clusters" && (
        <div className="view-pane" role="tabpanel" aria-label="Hidden Clusters">
          <ContagionPanel
            data={contagion}
            loading={loading}
            view="clusters"
            selectedClusterId={selectedClusterId}
            onSelectCluster={setSelectedClusterId}
            onOpen={onOpen}
          />
        </div>
      )}

      {subView === "shocks" && (
        <div className="view-pane" role="tabpanel" aria-label="Macro Stress Tests">
          <ContagionPanel
            data={contagion}
            loading={loading}
            view="shocks"
            selectedScenarioId={selectedScenarioId}
            onSelectScenario={setSelectedScenarioId}
            onOpen={onOpen}
          />
        </div>
      )}

      {subView === "filings" && (
        <div
          className="view-pane grid grid-cols-1 items-start gap-5 lg:grid-cols-12"
          role="tabpanel"
          aria-label="Filing Risks & Promoters"
        >
          <div className="surface-card min-w-0 space-y-4 rounded-2xl p-5 lg:col-span-7">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-main">Filing Risk Themes</h2>
                <p className="mt-0.5 text-xs text-dim">
                  Extracted from verified earnings-call quotes
                </p>
              </div>

              <div
                className="inline-flex flex-wrap items-center gap-1"
                role="group"
                aria-label="Filter filing risks"
              >
                {(
                  [
                    { id: "all", label: "All", count: themes.length },
                    { id: "shared", label: "Shared", count: sharedThemes.length },
                    { id: "single", label: "Single stock", count: singleThemes.length },
                  ] as Array<{ id: FilingFilter; label: string; count: number }>
                ).map((filter) => {
                  const active = filingFilter === filter.id;
                  return (
                    <button
                      key={filter.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFilingFilter(filter.id)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] transition ${
                        active
                          ? "surface-subtle font-semibold text-main"
                          : "font-medium text-sub hover:bg-[var(--bg-hover)] hover:text-main"
                      }`}
                    >
                      {filter.label} <span className="money">({filter.count})</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {filingPending ? (
              <div className="space-y-2" aria-label="Loading filing risk themes">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-16 animate-pulse rounded-xl bg-[var(--bg-subtle)]" />
                ))}
              </div>
            ) : filteredThemes.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-dim">
                {themes.length === 0
                  ? "No quote-verified filing risk theme is cached for these holdings yet."
                  : `No ${filingFilter === "shared" ? "shared" : "single-stock"} filing risks in this portfolio.`}
              </p>
            ) : (
              <ul className="space-y-3">
                {filteredThemes.map((theme) => (
                  <li key={theme.id} className="surface-subtle min-w-0 space-y-3 rounded-xl p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="break-words text-sm font-semibold text-main">
                            {theme.label}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              theme.shared ? "tint-amber" : "tint-neutral"
                            }`}
                          >
                            {theme.shared
                              ? `Shared · ${theme.stockCount} ${theme.stockCount === 1 ? "stock" : "stocks"}`
                              : "Single stock"}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {theme.stocks.map((stock) => (
                            <span
                              key={`${stock.ticker}-${stock.pageNumber}`}
                              className="money surface-card rounded-md px-2 py-0.5 text-[10px] font-medium text-sub"
                            >
                              {stock.ticker}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="money text-sm font-bold text-main">
                          {money.format(theme.exposureInr)}
                        </div>
                        <div className="money mt-0.5 text-[11px] text-dim">
                          {pct2.format(theme.exposurePct)}%
                        </div>
                      </div>
                    </div>

                    {theme.stocks.length > 0 && (
                      <details className="group">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-[11px] font-medium text-sub hover:text-main">
                          View verified quote
                          <span
                            aria-hidden
                            className="inline-block transition group-open:rotate-180"
                          >
                            ▾
                          </span>
                        </summary>
                        <div className="mt-2 space-y-3">
                          {theme.stocks.map((stock, index) => (
                            <div
                              key={`${stock.ticker}-${stock.pageNumber}-${index}`}
                              className="surface-card min-w-0 space-y-1.5 rounded-lg p-3"
                            >
                              <div className="flex flex-wrap items-baseline justify-between gap-2">
                                <span className="text-[11px] font-semibold text-main">
                                  {stock.ticker} · Page {stock.pageNumber}
                                </span>
                                <span className="text-[10px] text-dim">{stock.headline}</span>
                              </div>
                              {stock.claim && (
                                <p className="break-words text-[11px] leading-relaxed text-sub">
                                  {stock.claim}
                                </p>
                              )}
                              <blockquote className="break-words border-l-2 border-[var(--border-hairline)] pl-2.5 text-[11px] italic leading-relaxed text-main">
                                “{stock.quote}”
                              </blockquote>
                              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                <span className="money text-[10px] text-dim">
                                  {money.format(stock.exposureInr)} · {pct2.format(stock.weightPct)}%
                                  of portfolio
                                </span>
                                <button
                                  type="button"
                                  onClick={() => onOpen(stock.ticker)}
                                  className="btn-ghost min-h-7 rounded-lg px-2.5 py-1 text-[10px] font-medium"
                                >
                                  Open {stock.ticker} brief
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="surface-card min-w-0 space-y-4 rounded-2xl p-5 lg:col-span-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-main">Promoter Holding Radar</h2>
                <p className="mt-0.5 text-xs text-dim">
                  Latest holding &amp; four-quarter trend
                </p>
              </div>
              {promoterRows.length > 0 && (
                <span
                  className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                    pledgedCount > 0 ? "tint-rose" : "tint-emerald"
                  }`}
                >
                  {pledgedCount} {pledgedCount === 1 ? "Pledge" : "Pledges"}
                </span>
              )}
            </div>

            {promoterRows.length === 0 ? (
              <p className="text-[11px] leading-relaxed text-dim">
                No promoter shareholding data is cached for these holdings yet.
              </p>
            ) : (
              <>
                <ul className="divide-y divide-[var(--border-hairline)]">
                  {visiblePromoters.map((promoter) => {
                    const trend = trendFor(promoter.changeBps);
                    const pledge = pledgeFor(promoter.pledgePct);
                    return (
                      <li key={promoter.symbol} className="py-3.5 first:pt-0 last:pb-0">
                        <div className="flex items-start justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => onOpen(promoter.symbol)}
                            title={`Open ${promoter.symbol} brief`}
                            className="row-item -mx-1 flex min-w-0 items-center gap-2.5 rounded-lg px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
                          >
                            <TickerAvatar symbol={promoter.symbol} size="sm" />
                            <span className="truncate text-xs font-semibold text-main">
                              {promoter.symbol}
                            </span>
                          </button>
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${TONE_CLASS[trend.tone]}`}
                            >
                              {trend.label}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${TONE_CLASS[pledge.tone]}`}
                            >
                              {pledge.label}
                            </span>
                          </div>
                        </div>

                        <div className="mt-2 flex items-center gap-3 pl-9">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.max(0, Math.min(100, promoter.latestPct))}%`,
                                background: "var(--emerald-text)",
                              }}
                            />
                          </div>
                          <span className="money w-14 shrink-0 text-right text-xs font-semibold text-main">
                            {pct2.format(promoter.latestPct)}%
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {promoterRows.length > PROMOTER_PREVIEW && (
                  <button
                    type="button"
                    onClick={() => setShowAllPromoters((value) => !value)}
                    className="surface-subtle w-full rounded-xl py-2 text-xs font-medium text-sub transition hover:text-main"
                  >
                    {showAllPromoters
                      ? `Show top ${PROMOTER_PREVIEW} holdings`
                      : `Show all ${promoterRows.length} holdings`}
                  </button>
                )}
              </>
            )}

            {flags?.promoter && flags.promoter.length > 0 && (
              <div className="rounded-xl border border-[var(--amber-edge)] bg-[var(--amber-bg)] px-3 py-2.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[var(--amber-text)]">
                  Promoter selling or pledge flagged
                </p>
                <ul className="mt-1.5 space-y-1">
                  {flags.promoter.map((flag) => (
                    <li
                      key={flag.ticker}
                      className="break-words text-[11px] leading-relaxed text-sub"
                    >
                      {flag.message}{" "}
                      <span className="money">
                        ({money.format(flag.exposureInr ?? 0)} exposure)
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
