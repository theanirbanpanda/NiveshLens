"use client";

import { useMemo, useState } from "react";
import type { ContagionResult } from "@/lib/contagionEngine";
import type { RiskReport } from "@/lib/types";
import type { AnalyzeResponse, HealthResponse, ScanState, WorkspaceTab, PortfolioAnnouncement } from "@/lib/uiTypes";
import { money } from "../ui";
import { Badge } from "./shared";
import { TickerAvatar } from "./TickerAvatar";
import { compactInr, money2, pctFmt, signedMoney, tone } from "../format";
import { PortfolioHealthCard } from "./PortfolioHealthCard";
import { AllocationCard } from "./AllocationCard";
import { AnnouncementsPreview } from "./AnnouncementsFeed";
import type { AnnouncementsState } from "./useAnnouncements";

type Filter = "all" | "equities" | "etfs" | "flagged" | "unindexed";
type Metric = "pnl" | "value" | "weight";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "equities", label: "Equities" },
  { id: "etfs", label: "ETFs" },
  { id: "flagged", label: "Flagged" },
  { id: "unindexed", label: "Not scanned" },
];

const METRICS: Array<{ id: Metric; label: string }> = [
  { id: "pnl", label: "Overall P&L" },
  { id: "value", label: "Value" },
  { id: "weight", label: "Weight" },
];

type SurveillanceRow = NonNullable<RiskReport["surveillance"]>["rows"][number];

const TILE_TONE = {
  emerald: "text-[var(--emerald-text)]",
  rose: "text-[var(--rose-text)]",
  amber: "text-[var(--amber-text)]",
  slate: "text-main",
} as const;

function VerdictTile({
  label,
  metric,
  detail,
  tint = "slate",
  onClick,
}: {
  label: string;
  metric: string;
  detail: string;
  tint?: keyof typeof TILE_TONE;
  onClick?: () => void;
}) {
  const body = (
    <>
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-dim">{label}</span>
        {onClick && <span className="text-[11px] text-dim transition group-hover:text-main">→</span>}
      </div>
      <p className={`money mt-2 break-words text-[17px] font-semibold leading-tight tracking-tight ${TILE_TONE[tint]}`}>
        {metric}
      </p>
      <p className="mt-1 break-words text-[11px] leading-relaxed text-sub">{detail}</p>
    </>
  );

  if (!onClick) {
    return <div className="surface-card flex min-w-0 flex-col rounded-2xl p-4">{body}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      className="surface-card card-lift group flex min-w-0 flex-col rounded-2xl p-4 text-left"
    >
      {body}
    </button>
  );
}

/**
 * Overview in sixty seconds: a four-tile verdict strip, portfolio health beside
 * allocation, then the holdings table. Detail lives one level down — in the
 * flag disclosure, the drawer or the management tab — never on the first screen.
 */
export function OverviewTab({
  data,
  scan,
  newlyIndexed,
  scanning,
  onScan,
  onOpen,
  onNavigate,
  health,
  healthLoading,
  taxSavings,
  contagion,
  contagionLoading,
  announcements,
  onViewAnnouncements,
  onAskAnnouncement,
  onRetryHealth,
}: {
  data: AnalyzeResponse;
  scan: Record<string, ScanState>;
  newlyIndexed: Set<string>;
  scanning: boolean;
  onScan: (ticker: string) => void;
  onOpen: (ticker: string) => void;
  onNavigate: (tab: WorkspaceTab) => void;
  health: HealthResponse | null;
  healthLoading: boolean;
  taxSavings: number;
  contagion: ContagionResult | null;
  contagionLoading: boolean;
  announcements: AnnouncementsState;
  onViewAnnouncements: () => void;
  onAskAnnouncement: (item: PortfolioAnnouncement) => void;
  onRetryHealth?: () => void;
}) {
  const { holdings, risk } = data;
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [metric, setMetric] = useState<Metric>("weight");
  const [showAll, setShowAll] = useState(false);

  const surveillance = useMemo(() => {
    const map = new Map<string, SurveillanceRow>();
    for (const row of risk.surveillance?.rows ?? []) map.set(row.symbol.toUpperCase(), row);
    return map;
  }, [risk.surveillance]);

  const profitCount = useMemo(() => holdings.filter((h) => h.pnl > 0).length, [holdings]);
  const lossCount = useMemo(() => holdings.filter((h) => h.pnl < 0).length, [holdings]);

  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    const metricValue = (h: AnalyzeResponse["holdings"][number]) =>
      metric === "pnl" ? h.pnl : metric === "value" ? h.currentValue : h.weightPct;
    return holdings
      .filter((h) => {
        if (q && !h.symbol.toUpperCase().includes(q) && !h.sector.toUpperCase().includes(q)) return false;
        switch (filter) {
          case "equities":
            return !h.isEtf;
          case "etfs":
            return h.isEtf;
          case "flagged":
            return surveillance.has(h.symbol.toUpperCase());
          case "unindexed":
            return !h.isEtf && !h.indexed && !newlyIndexed.has(h.symbol);
          default:
            return true;
        }
      })
      .sort((a, b) => metricValue(b) - metricValue(a));
  }, [holdings, filter, query, metric, surveillance, newlyIndexed]);

  const expanded = showAll || Boolean(query.trim()) || filter !== "all";
  const visible = expanded ? rows : rows.slice(0, 6);

  const diversification = risk.diversification;
  const concentrationTint =
    diversification.verdict === "Concentrated"
      ? "rose"
      : diversification.verdict === "Balanced"
        ? "amber"
        : "emerald";

  return (
    <div className="space-y-5">
      <section className="no-print grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Portfolio verdict">
        <VerdictTile
          label="Value & P&L"
          metric={compactInr(risk.totals.currentValue)}
          detail={`${profitCount} in profit · ${lossCount} in loss`}
          tint={risk.totals.pnl > 0 ? "emerald" : risk.totals.pnl < 0 ? "rose" : "slate"}
        />
        <VerdictTile
          label="Portfolio health"
          metric={health ? `${health.counts.red} red · ${health.counts.green} green` : "Reading filings…"}
          detail={
            health
              ? `${health.counts.watch} watchouts across ${health.coverage.indexedHoldings}/${health.coverage.equityHoldings} indexed holdings`
              : "Classifying verified concall flags."
          }
          tint={health && health.counts.red > 0 ? "rose" : "slate"}
          onClick={() =>
            document.getElementById("portfolio-health")?.scrollIntoView({ behavior: "smooth", block: "start" })
          }
        />
        <VerdictTile
          label="Concentration"
          metric={`${diversification.verdict} · ${diversification.score}/100`}
          detail={`Top 5 hold ${diversification.top5WeightPct.toFixed(1)}% · Effective N: ${diversification.effectiveN.toFixed(1)}`}
          tint={concentrationTint}
        />
        <VerdictTile
          label="Tax-loss window"
          metric={compactInr(taxSavings)}
          detail="Harvestable STCG saving before 31 Mar."
          tint="emerald"
          onClick={() => onNavigate("tax")}
        />
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <PortfolioHealthCard
          id="portfolio-health"
          health={health}
          loading={healthLoading}
          onOpen={onOpen}
          onViewAll={() => onNavigate("ipo")}
          onRetry={onRetryHealth}
        />
        <AllocationCard
          risk={risk}
          contagion={contagion}
          contagionLoading={contagionLoading}
          totalValue={risk.totals.currentValue}
          holdingsCount={holdings.length}
          onNavigate={() => onNavigate("risks")}
        />
      </section>

      <AnnouncementsPreview
        state={announcements}
        onViewAll={onViewAnnouncements}
        onAsk={onAskAnnouncement}
      />

      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-main">Holdings</h2>
            <p className="mt-0.5 text-[11px] text-dim">
              {expanded ? `${rows.length} of ${holdings.length} shown` : `Top 6 by ${metric === "pnl" ? "P&L" : metric}`}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-sub transition hover:bg-[var(--bg-hover)] hover:text-main"
          >
            {showAll ? "Show less" : `View all (${holdings.length}) →`}
          </button>
        </div>

        <div className="surface-card overflow-hidden rounded-2xl">
          <div className="no-print flex flex-col gap-3 border-b border-[var(--border-hairline)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex min-w-0 flex-wrap items-center gap-1" role="group" aria-label="Filter holdings">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  aria-pressed={filter === f.id}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                    filter === f.id ? "tint-neutral" : "text-sub hover:bg-[var(--bg-hover)] hover:text-main"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex items-center gap-0.5 rounded-full bg-[var(--bg-subtle)] p-0.5" role="group" aria-label="Sort holdings by">
                {METRICS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMetric(m.id)}
                    aria-pressed={metric === m.id}
                    className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium transition ${
                      metric === m.id ? "bg-[var(--bg-surface)] text-main shadow-[var(--shadow-card)]" : "text-sub hover:text-main"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="relative min-w-0 sm:w-44">
                <svg
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-dim"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  viewBox="0 0 24 24"
                  aria-hidden
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
                </svg>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search holdings…"
                  aria-label="Search holdings"
                  className="input-clean w-full rounded-xl py-1.5 pl-8 pr-3 text-[11px]"
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            {visible.length === 0 ? (
              <p className="px-5 py-10 text-center text-xs text-dim">
                No holding matches this filter. Clear the search or switch the filter.
              </p>
            ) : (
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[10px] font-medium uppercase tracking-wider text-dim">
                    <th className="py-2.5 pl-4 pr-3 sm:pl-5">Company</th>
                    <th className={`hidden px-3 py-2.5 text-right sm:table-cell ${metric === "value" ? "text-main" : ""}`}>
                      Value
                    </th>
                    <th className={`px-3 py-2.5 text-right ${metric === "pnl" ? "text-main" : ""}`}>Return</th>
                    <th className={`px-3 py-2.5 text-right ${metric === "weight" ? "text-main" : ""}`}>
                      Weight
                    </th>
                    <th className="w-16 py-2.5 pl-2 pr-4 sm:pr-5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {visible.map((h) => {
                    const key = h.symbol.toUpperCase();
                    const surv = surveillance.get(key);
                    const state = scan[h.symbol] ?? undefined;
                    const isIndexed = h.indexed || newlyIndexed.has(h.symbol) || state === "indexed";
                    const openable = isIndexed && !h.isEtf;
                    return (
                      <tr
                        key={h.symbol}
                        onClick={openable ? () => onOpen(h.symbol) : undefined}
                        className={`row-item group ${openable ? "cursor-pointer" : ""}`}
                      >
                        <td className="min-w-0 py-2.5 pl-4 pr-3 sm:pl-5">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <TickerAvatar symbol={h.symbol} />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-semibold text-main">{h.symbol}</span>
                                {h.isEtf && <Badge tone="etf">ETF</Badge>}
                                {surv &&
                                  (surv.reason === "T2T series" ? (
                                    <Badge tone="t2t">T2T</Badge>
                                  ) : (
                                    <Badge tone="asm">ASM</Badge>
                                  ))}
                              </div>
                              <p className="mt-0.5 hidden truncate text-[10px] text-dim sm:block">
                                <span className="uppercase tracking-wide">{h.sector}</span>
                                <span> · avg {money2.format(h.avgPrice)}</span>
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className={`money hidden whitespace-nowrap px-3 py-2.5 text-right text-xs sm:table-cell ${metric === "value" ? "font-medium text-main" : "text-sub"}`}>
                          {compactInr(h.currentValue)}
                        </td>
                        <td className={`whitespace-nowrap px-3 py-2.5 text-right text-xs ${tone(h.pnl)}`}>
                          <span className="money block">{signedMoney(h.pnl, money)}</span>
                          <span className="money block text-[10px] opacity-80">{pctFmt(h.pnlPct)}</span>
                        </td>
                        <td className={`money whitespace-nowrap px-3 py-2.5 text-right text-xs ${metric === "weight" ? "font-medium text-main" : "text-sub"}`}>
                          {h.weightPct.toFixed(1)}%
                        </td>
                        <td className="whitespace-nowrap py-2.5 pl-2 pr-4 text-right sm:pr-5">
                          {h.isEtf ? (
                            <span className="text-[10px] text-dim">—</span>
                          ) : openable ? (
                            <span className="text-[11px] text-dim transition group-hover:text-main">Brief ›</span>
                          ) : state === "scanning" || state === "queued" ? (
                            <span className="text-[10px] text-dim">Scanning…</span>
                          ) : state === "no_filing" ? (
                            <span className="text-[10px] text-dim">No filing</span>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onScan(h.symbol);
                              }}
                              disabled={scanning}
                              className="rounded-lg px-1.5 py-1 text-[10px] font-medium text-dim transition hover:bg-[var(--bg-hover)] hover:text-main disabled:opacity-50"
                              title={`Scan ${h.symbol} for an earnings call`}
                            >
                              {state === "failed" ? "Retry" : "Scan"}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
