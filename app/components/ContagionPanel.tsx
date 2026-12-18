"use client";

import { useState } from "react";
import type { ContagionResult, Scenario, ScenarioImpact } from "@/lib/contagionEngine";
import { TickerAvatar } from "./workspace/TickerAvatar";
import { money } from "./ui";

const pct1 = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const pct2 = new Intl.NumberFormat("en-IN", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const CLUSTER_PREVIEW = 6;

const ACRONYMS = new Set([
  "ETF",
  "IT",
  "FMCG",
  "AI",
  "NBFC",
  "PSU",
  "EPC",
  "EV",
  "US",
  "EU",
  "BFSI",
  "QSR",
  "OEM",
  "API",
  "SME",
  "REIT",
  "INVIT",
]);

function displaySector(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "Unclassified";
  if (trimmed !== trimmed.toUpperCase()) return trimmed;
  return trimmed
    .toLowerCase()
    .split(/\s+/)
    .map((word) => {
      const clean = word.replace(/[^a-z0-9]/g, "");
      if (ACRONYMS.has(clean.toUpperCase())) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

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

function basisLabel(basis: ScenarioImpact["basis"]): string {
  if (basis === "disclosed_mix") return "management-disclosed exposure";
  if (basis === "deterministic_etf") return "ETF pass-through";
  return "full position exposed";
}

function polarityWord(polarity: ScenarioImpact["polarity"]): string {
  if (polarity === "positive") return "Positive";
  if (polarity === "negative") return "Negative";
  return "Mixed";
}

function impactTone(value: number): string {
  if (value < 0) return "text-[var(--rose-text)]";
  if (value > 0) return "text-[var(--emerald-text)]";
  return "text-dim";
}

export function ContagionPanel({
  data,
  loading,
  view = "clusters",
  selectedClusterId = null,
  onSelectCluster,
  selectedScenarioId = null,
  onSelectScenario,
  onOpen,
}: {
  data: ContagionResult | null;
  loading: boolean;
  view?: "clusters" | "shocks";
  selectedClusterId?: string | null;
  onSelectCluster?: (factorId: string) => void;
  selectedScenarioId?: string | null;
  onSelectScenario?: (scenarioId: string) => void;
  onOpen?: (ticker: string) => void;
}) {
  if (!data) {
    return (
      <p className="surface-card rounded-2xl px-5 py-6 text-xs leading-relaxed text-dim">
        {loading
          ? "Mapping economic exposures…"
          : "No economic exposure map is stored for these holdings yet."}
      </p>
    );
  }
  return view === "shocks" ? (
    <ShocksView
      data={data}
      selectedScenarioId={selectedScenarioId}
      onSelectScenario={onSelectScenario}
      onOpen={onOpen}
    />
  ) : (
    <ClustersView
      data={data}
      selectedClusterId={selectedClusterId}
      onSelectCluster={onSelectCluster}
      onOpen={onOpen}
    />
  );
}

function ClustersView({
  data,
  selectedClusterId,
  onSelectCluster,
  onOpen,
}: {
  data: ContagionResult;
  selectedClusterId: string | null;
  onSelectCluster?: (factorId: string) => void;
  onOpen?: (ticker: string) => void;
}) {
  const [clusterMode, setClusterMode] = useState<"clusters" | "broker">("clusters");
  const [showAllClusters, setShowAllClusters] = useState(false);

  const clusters = data.clusters;
  const brokerSectors = data.brokerSectors;
  const selectedCluster =
    clusters.find((c) => c.factorId === selectedClusterId) ?? clusters[0] ?? null;
  const maxClusterPct = Math.max(1, ...clusters.map((c) => c.exposurePct));
  const maxBrokerPct = Math.max(1, ...brokerSectors.map((s) => s.exposurePct));
  const visibleClusters = showAllClusters ? clusters : clusters.slice(0, CLUSTER_PREVIEW);
  const topCluster = clusters[0] ?? null;
  const topBroker = brokerSectors[0] ?? null;
  const holdingMeta = new Map(data.holdings.map((h) => [h.symbol, h]));

  const sectorNames = selectedCluster
    ? [
        ...new Set(
          selectedCluster.holdings.map((h) =>
            displaySector(holdingMeta.get(h.symbol)?.sector ?? ""),
          ),
        ),
      ]
    : [];

  const topDiff = topCluster && topBroker ? topCluster.exposurePct - topBroker.exposurePct : 0;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="surface-card min-w-0 space-y-4 rounded-2xl p-5 lg:col-span-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-main">
                {clusterMode === "clusters" ? "True Economic Clusters" : "Broker Sector Tags"}
              </h2>
              <p className="mt-0.5 text-xs text-dim">
                {clusterMode === "clusters"
                  ? "Select any cluster to inspect its cross-sector holdings"
                  : "How your broker labels the same holdings"}
              </p>
            </div>

            <div
              className="surface-subtle inline-flex items-center rounded-lg border border-[var(--border-hairline)] p-0.5"
              role="group"
              aria-label="Compare economic clusters with broker sector tags"
            >
              <button
                type="button"
                onClick={() => setClusterMode("clusters")}
                aria-pressed={clusterMode === "clusters"}
                className={`rounded-md px-2.5 py-1 text-[11px] transition ${
                  clusterMode === "clusters"
                    ? "surface-card font-semibold text-main shadow-sm"
                    : "font-medium text-sub hover:text-main"
                }`}
              >
                Economic Clusters
              </button>
              <button
                type="button"
                onClick={() => setClusterMode("broker")}
                aria-pressed={clusterMode === "broker"}
                className={`rounded-md px-2.5 py-1 text-[11px] transition ${
                  clusterMode === "broker"
                    ? "surface-card font-semibold text-main shadow-sm"
                    : "font-medium text-sub hover:text-main"
                }`}
              >
                Compare Broker Tags
              </button>
            </div>
          </div>

          {clusterMode === "broker" ? (
            brokerSectors.length === 0 ? (
              <p className="text-xs leading-relaxed text-dim">
                No broker sector tags are stored for these holdings yet.
              </p>
            ) : (
              <>
                {topCluster && topBroker && (
                  <div className="surface-subtle rounded-xl p-3.5">
                    <p className="text-[11px] leading-relaxed text-sub">
                      {topDiff > 0.05 ? (
                        <>
                          Broker tags understate your top concentration by{" "}
                          <span
                            className="money font-semibold"
                            style={{ color: "var(--amber-text)" }}
                          >
                            +{pct1.format(topDiff)} percentage points
                          </span>{" "}
                          — your largest broker sector is{" "}
                          <span className="money font-medium text-main">
                            {pct1.format(topBroker.exposurePct)}%
                          </span>{" "}
                          ({displaySector(topBroker.sector)}), while your largest economic
                          exposure is{" "}
                          <span className="money font-medium text-main">
                            {pct1.format(topCluster.exposurePct)}%
                          </span>{" "}
                          ({topCluster.label}).
                        </>
                      ) : (
                        <>
                          Your largest broker sector is{" "}
                          <span className="money font-medium text-main">
                            {pct1.format(topBroker.exposurePct)}%
                          </span>{" "}
                          ({displaySector(topBroker.sector)}), compared with your largest
                          economic exposure at{" "}
                          <span className="money font-medium text-main">
                            {pct1.format(topCluster.exposurePct)}%
                          </span>{" "}
                          ({topCluster.label}).
                        </>
                      )}
                    </p>
                  </div>
                )}

                <div className="space-y-1.5">
                  {brokerSectors.map((sector) => (
                    <div
                      key={sector.sector}
                      className="surface-subtle min-w-0 space-y-2 rounded-xl px-3.5 py-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 break-words text-xs font-medium text-main">
                          {displaySector(sector.sector)}
                        </span>
                        <div className="flex shrink-0 items-center gap-2.5">
                          <span className="money text-[11px] text-sub">
                            {money.format(sector.exposureInr)} · {sector.holdingsCount}{" "}
                            {sector.holdingsCount === 1 ? "holding" : "holdings"}
                          </span>
                          <span className="money w-12 text-right text-xs font-semibold text-main">
                            {pct1.format(sector.exposurePct)}%
                          </span>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(
                              2,
                              Math.min(100, (sector.exposurePct / maxBrokerPct) * 100),
                            )}%`,
                            background: "var(--text-secondary)",
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )
          ) : clusters.length === 0 ? (
            <p className="text-xs leading-relaxed text-dim">
              No mapped economic cluster is stored for these holdings yet.
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                {visibleClusters.map((cluster) => {
                  const isSelected = selectedCluster?.factorId === cluster.factorId;
                  const high = cluster.exposurePct >= 30;
                  return (
                    <button
                      key={cluster.factorId}
                      type="button"
                      onClick={() => onSelectCluster?.(cluster.factorId)}
                      aria-pressed={isSelected}
                      className={`row-item w-full rounded-xl border px-3.5 py-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
                        isSelected
                          ? "surface-subtle border-[var(--border-focus)]"
                          : "border-transparent hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="break-words text-[13px] font-medium leading-snug text-main">
                            {cluster.label}
                          </div>
                          <div className="money mt-0.5 text-[11px] text-dim">
                            {money.format(cluster.exposureInr)} · {cluster.stockCount}{" "}
                            {cluster.stockCount === 1 ? "holding" : "holdings"}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span
                            className="money text-xs font-semibold"
                            style={{
                              color: high ? "var(--amber-text)" : "var(--text-primary)",
                            }}
                          >
                            {pct1.format(cluster.exposurePct)}%
                          </span>
                          <span aria-hidden className="text-sm text-dim">
                            ›
                          </span>
                        </div>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(
                              2,
                              Math.min(100, (cluster.exposurePct / maxClusterPct) * 100),
                            )}%`,
                            background: high ? "var(--amber-text)" : "var(--text-secondary)",
                          }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>

              {clusters.length > CLUSTER_PREVIEW && (
                <button
                  type="button"
                  onClick={() => setShowAllClusters((value) => !value)}
                  className="surface-subtle w-full rounded-xl py-2 text-xs font-medium text-sub transition hover:text-main"
                >
                  {showAllClusters
                    ? `Show top ${CLUSTER_PREVIEW} clusters`
                    : `Show all ${clusters.length} clusters`}
                </button>
              )}
            </>
          )}
        </div>

        <div className="surface-card min-w-0 space-y-5 rounded-2xl p-5 lg:sticky lg:top-24 lg:col-span-5">
          {selectedCluster ? (
            <>
              <div className="space-y-1.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-dim">
                  Cluster X-Ray
                </p>
                <h3 className="break-words text-base font-bold leading-snug text-main">
                  {selectedCluster.label}
                </h3>
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 pt-0.5">
                  <span
                    className="money text-2xl font-bold"
                    style={{
                      color:
                        selectedCluster.exposurePct >= 30
                          ? "var(--amber-text)"
                          : "var(--text-primary)",
                    }}
                  >
                    {pct1.format(selectedCluster.exposurePct)}%
                  </span>
                  <span className="money text-sm font-medium text-sub">
                    {money.format(selectedCluster.exposureInr)}
                  </span>
                  <span className="text-xs text-dim">
                    · {selectedCluster.holdings.length}{" "}
                    {selectedCluster.holdings.length === 1 ? "holding" : "holdings"}
                  </span>
                </div>
              </div>

              {sectorNames.length > 0 && (
                <div className="surface-subtle space-y-2 rounded-xl p-3.5">
                  <p className="text-[11px] font-semibold text-main">
                    {sectorNames.length > 1
                      ? `Cuts across ${sectorNames.length} broker sector tags`
                      : "Broker sector tag"}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {sectorNames.map((sector) => (
                      <span
                        key={sector}
                        className="surface-card rounded-md px-2 py-0.5 text-[10px] font-medium text-sub"
                      >
                        {sector}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-dim">
                  Exposed holdings
                </p>
                <ul className="space-y-1">
                  {selectedCluster.holdings.map((holding) => {
                    const meta = holdingMeta.get(holding.symbol);
                    const sector = displaySector(meta?.sector ?? "");
                    const weightPct =
                      data.totals.portfolioValue > 0
                        ? (holding.exposureInr / data.totals.portfolioValue) * 100
                        : 0;
                    return (
                      <li key={holding.symbol}>
                        <button
                          type="button"
                          onClick={() => onOpen?.(holding.symbol)}
                          title={`Open ${holding.symbol} brief`}
                          className="row-item flex w-full items-center justify-between gap-3 rounded-xl px-2 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <TickerAvatar symbol={holding.symbol} size="sm" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-main">
                                {holding.symbol}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1">
                                <span className="tint-neutral rounded-md px-1.5 py-0.5 text-[9px] font-medium">
                                  {sector}
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <div className="money text-xs font-semibold text-main">
                              {money.format(holding.exposureInr)}
                            </div>
                            <div className="money mt-0.5 text-[10px] text-dim">
                              {pct1.format(weightPct)}% of portfolio
                            </div>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </>
          ) : (
            <p className="text-xs leading-relaxed text-dim">
              Select a cluster to see the holdings behind it.
            </p>
          )}
        </div>
      </div>

      {data.uncovered.length > 0 && (
        <p className="px-1 text-[10px] leading-relaxed text-dim">
          <span className="font-medium text-sub">Not yet mapped:</span>{" "}
          {data.uncovered.map((u) => u.symbol).join(", ")} —{" "}
          {money.format(data.totals.uncoveredValue)}. No exposure estimate is shown for these
          holdings.
        </p>
      )}
    </div>
  );
}

function ScenarioCard({
  scenario,
  selected = false,
  maxAbs,
  onSelect,
}: {
  scenario: Scenario;
  selected?: boolean;
  maxAbs?: number;
  onSelect?: (scenarioId: string) => void;
}) {
  const hurt = scenario.affected.filter((a) => a.impactInr < 0);
  const helped = scenario.affected.filter((a) => a.impactInr > 0);
  const tone = impactTone(scenario.impactInr);
  const barMax = Math.max(1, maxAbs ?? Math.abs(scenario.impactInr));
  const width = Math.max(10, Math.min(100, (Math.abs(scenario.impactInr) / barMax) * 100));

  const content = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="break-words text-[13px] font-medium leading-snug text-main">
            {scenario.label}
          </div>
          <div className="mt-1 text-[11px] text-dim">
            {scenario.shockLabel} · {hurt.length} hurt · {helped.length} helped
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className={`money text-xs font-bold ${tone}`}>{signedMoney(scenario.impactInr)}</div>
          <div className={`money mt-0.5 text-[10px] ${tone}`}>
            {signedPct(scenario.impactPctOfPortfolio, 2)}
            <span className="sr-only"> of portfolio</span>
          </div>
        </div>
      </div>
      <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: `${width}%`,
            background:
              scenario.impactInr < 0
                ? "var(--rose-text)"
                : scenario.impactInr > 0
                  ? "var(--emerald-text)"
                  : "var(--text-muted)",
          }}
        />
      </div>
    </>
  );

  if (!onSelect) {
    return <div className="surface-subtle min-w-0 rounded-xl px-3.5 py-3.5">{content}</div>;
  }

  return (
    <button
      type="button"
      onClick={() => onSelect(scenario.id)}
      aria-pressed={selected}
      className={`row-item w-full rounded-xl border px-3.5 py-3.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)] ${
        selected
          ? "surface-subtle border-[var(--border-focus)]"
          : "border-transparent hover:bg-[var(--bg-hover)]"
      }`}
    >
      {content}
    </button>
  );
}

function ShocksView({
  data,
  selectedScenarioId,
  onSelectScenario,
  onOpen,
}: {
  data: ContagionResult;
  selectedScenarioId: string | null;
  onSelectScenario?: (scenarioId: string) => void;
  onOpen?: (ticker: string) => void;
}) {
  const scenarios = [...data.scenarios].sort((a, b) => a.impactInr - b.impactInr);
  const selectedScenario =
    scenarios.find((s) => s.id === selectedScenarioId) ?? scenarios[0] ?? null;
  const maxAbs = Math.max(1, ...scenarios.map((s) => Math.abs(s.impactInr)));

  if (!selectedScenario) {
    return (
      <p className="surface-card rounded-2xl px-5 py-6 text-xs leading-relaxed text-dim">
        No macro stress test is stored for these holdings yet.
      </p>
    );
  }

  const affected = selectedScenario.affected;
  const hurt = affected.filter((a) => a.impactInr < 0);
  const helped = affected.filter((a) => a.impactInr > 0);
  const hurtTotal = hurt.reduce((sum, a) => sum + a.impactInr, 0);
  const helpedTotal = helped.reduce((sum, a) => sum + a.impactInr, 0);
  const hurtRatio = affected.length > 0 ? (hurt.length / affected.length) * 100 : 0;
  const netTone = impactTone(selectedScenario.impactInr);

  return (
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
      <div className="surface-card min-w-0 space-y-4 rounded-2xl p-5 lg:col-span-5">
        <div>
          <h2 className="text-sm font-semibold text-main">Macro Stress Tests</h2>
          <p className="mt-0.5 text-xs text-dim">
            Ranked worst-to-mildest net portfolio impact
          </p>
        </div>

        <div className="space-y-2">
          {scenarios.map((scenario) => (
            <ScenarioCard
              key={scenario.id}
              scenario={scenario}
              selected={selectedScenario.id === scenario.id}
              maxAbs={maxAbs}
              onSelect={onSelectScenario}
            />
          ))}
        </div>
      </div>

      <div className="surface-card min-w-0 space-y-5 rounded-2xl p-5 lg:sticky lg:top-24 lg:col-span-7">
        <div className="space-y-1">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-dim">
            Scenario Impact Breakdown
          </p>
          <h3 className="break-words text-base font-bold leading-snug text-main">
            {selectedScenario.label}{" "}
            <span className="text-xs font-normal text-dim">({selectedScenario.shockLabel})</span>
          </h3>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <div className="surface-subtle min-w-0 rounded-xl p-3.5">
            <p className="text-[10px] font-medium uppercase tracking-wide text-dim">Net Impact</p>
            <p className={`money mt-0.5 text-lg font-bold ${netTone}`}>
              {signedMoney(selectedScenario.impactInr)}
            </p>
            <p className={`money mt-0.5 text-[11px] ${netTone}`}>
              {signedPct(selectedScenario.impactPctOfPortfolio, 2)} of portfolio
            </p>
          </div>

          <div className="surface-subtle min-w-0 rounded-xl p-3.5">
            <p className="text-[10px] font-medium uppercase tracking-wide text-dim">
              Total Exposed
            </p>
            <p className="money mt-0.5 text-lg font-bold text-main">
              {money.format(selectedScenario.exposedInr)}
            </p>
            <p className="mt-0.5 text-[11px] text-dim">
              {affected.length} {affected.length === 1 ? "holding" : "holdings"}
            </p>
          </div>

          <div className="surface-subtle col-span-2 min-w-0 rounded-xl p-3.5 sm:col-span-1">
            <p className="text-[10px] font-medium uppercase tracking-wide text-dim">
              Hurt vs helped
            </p>
            {affected.length === 0 ? (
              <p className="mt-1 text-xs font-medium text-sub">No holdings affected</p>
            ) : (
              <>
                <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-xs font-semibold">
                  <span className="text-[var(--rose-text)]">{hurt.length} hurt</span>
                  <span className="text-dim">·</span>
                  <span className="text-[var(--emerald-text)]">{helped.length} helped</span>
                </p>
                <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
                  {hurt.length > 0 && (
                    <div
                      style={{ width: `${hurtRatio}%`, background: "var(--rose-text)" }}
                    />
                  )}
                  {helped.length > 0 && (
                    <div
                      style={{ width: `${100 - hurtRatio}%`, background: "var(--emerald-text)" }}
                    />
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {hurt.length > 0 && helped.length > 0 && (
          <div className="surface-subtle rounded-xl px-3.5 py-2.5 text-[11px] leading-relaxed text-sub">
            Opposing exposures partly offset:{" "}
            <span className="money font-semibold text-[var(--rose-text)]">
              {signedMoney(hurtTotal)}
            </span>{" "}
            across {hurt.length} hurt {hurt.length === 1 ? "holding" : "holdings"}, cushioned by{" "}
            <span className="money font-semibold text-[var(--emerald-text)]">
              {signedMoney(helpedTotal)}
            </span>{" "}
            across {helped.length} helped {helped.length === 1 ? "holding" : "holdings"}.
          </div>
        )}

        {hurt.length > 0 && (
          <ScenarioImpactList title="Hurt holdings" items={hurt} tone="rose" onOpen={onOpen} />
        )}
        {helped.length > 0 && (
          <ScenarioImpactList
            title="Helped holdings"
            items={helped}
            tone="emerald"
            onOpen={onOpen}
          />
        )}
      </div>
    </div>
  );
}

function ScenarioImpactList({
  title,
  items,
  tone,
  onOpen,
}: {
  title: string;
  items: ScenarioImpact[];
  tone: "rose" | "emerald";
  onOpen?: (ticker: string) => void;
}) {
  const badgeClass = tone === "rose" ? "tint-rose" : "tint-emerald";
  const amountClass =
    tone === "rose" ? "text-[var(--rose-text)]" : "text-[var(--emerald-text)]";
  const word = tone === "rose" ? "Hurt" : "Helped";

  return (
    <div className="space-y-1.5">
      <h4 className="text-[10px] font-semibold uppercase tracking-wider text-dim">
        {title} <span className="money font-medium normal-case tracking-normal">({items.length})</span>
      </h4>
      <ul className="divide-y divide-[var(--border-hairline)]">
        {items.map((item) => (
          <li key={item.symbol} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <TickerAvatar symbol={item.symbol} size="sm" />
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onOpen?.(item.symbol)}
                    title={`Open ${item.symbol} brief`}
                    className="row-item -mx-1 rounded-md px-1 py-0.5 text-left text-xs font-semibold text-main focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-focus)]"
                  >
                    {item.symbol}
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${badgeClass}`}
                    >
                      {word}
                    </span>
                    <span className="tint-neutral rounded-md px-1.5 py-0.5 text-[9px] font-medium">
                      {displaySector(item.sector)}
                    </span>
                  </div>
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className={`money text-xs font-semibold ${amountClass}`}>
                  {signedMoney(item.impactInr)}
                </div>
                <div className="money mt-0.5 text-[10px] text-dim">
                  {signedPct(item.impactPctOfPortfolio, 2)}
                  <span className="sr-only"> of portfolio</span>
                </div>
              </div>
            </div>

            <p className="mt-1.5 text-[11px] leading-relaxed text-sub">
              <span className="font-medium text-main">
                {polarityWord(item.polarity)} exposure
              </span>{" "}
              to {item.factorLabel} · <span className="money">{money.format(item.exposedInr)}</span>{" "}
              exposed · {basisLabel(item.basis)}
            </p>

            {item.quote && (
              <details className="group mt-1.5">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[10px] font-medium text-sub hover:text-main">
                  {item.pageNumber > 0
                    ? `Filing quote · Page ${item.pageNumber}`
                    : "Filing quote"}
                  <span
                    aria-hidden
                    className="inline-block transition group-open:rotate-180"
                  >
                    ▾
                  </span>
                </summary>
                <blockquote className="mt-1.5 break-words border-l-2 border-[var(--border-hairline)] pl-2.5 text-[11px] italic leading-relaxed text-sub">
                  “{item.quote}”
                </blockquote>
              </details>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
