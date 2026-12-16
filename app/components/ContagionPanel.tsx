"use client";

import type { ContagionResult, Scenario } from "@/lib/contagionEngine";
import { MiniBar, MiniStat, money } from "./ui";

/**
 * Contagion panel: true economic clusters vs broker sector tags, hidden
 * cross-sector linkages, and the deterministic macro shock simulator.
 * Every number is computed by `lib/contagionEngine.ts`; this file only renders.
 */
export function ContagionPanel({ data, loading }: { data: ContagionResult | null; loading: boolean }) {
  if (!data) {
    return (
      <p className="text-[11px] leading-relaxed text-dim">
        {loading ? "Mapping true economic clusters…" : "No dependency graph is stored for these holdings yet."}
      </p>
    );
  }
  const maxCluster = Math.max(1, ...data.clusters.map((c) => c.exposurePct));
  const maxSector = Math.max(1, ...data.brokerSectors.map((s) => s.exposurePct));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <MiniStat label="Covered value" value={`${data.totals.coveredPct.toFixed(0)}%`} />
        <MiniStat label="True clusters" value={String(data.clusters.length)} />
        <MiniStat label="ETF bypass" value={`${data.etfBypassed} funds`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">True economic clusters</h3>
          <p className="mt-0.5 text-[10px] text-dim">Management-disclosed mix where stated; full position flagged where not.</p>
          <ul className="mt-2 space-y-2">
            {data.clusters.slice(0, 8).map((c) => (
              <li key={c.factorId} className="min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 break-words text-[11px] text-sub">{c.label}</span>
                  <span className="money shrink-0 text-[11px] text-sub">{c.exposurePct.toFixed(1)}%</span>
                </div>
                <div className="mt-1"><MiniBar value={c.exposurePct} max={maxCluster} /></div>
                <p className="money mt-0.5 text-[10px] text-dim">
                  {money.format(c.exposureInr)} · {c.stockCount} holdings
                </p>
              </li>
            ))}
          </ul>
        </div>

        <div className="min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">Broker sector tags</h3>
          <ul className="mt-2 space-y-2">
            {data.brokerSectors.slice(0, 8).map((s) => (
              <li key={s.sector} className="min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0 break-words text-[11px] text-sub">{s.sector}</span>
                  <span className="money shrink-0 text-[11px] text-sub">{s.exposurePct.toFixed(1)}%</span>
                </div>
                <div className="mt-1"><MiniBar value={s.exposurePct} max={maxSector} tone="sky" /></div>
                <p className="money mt-0.5 text-[10px] text-dim">{money.format(s.exposureInr)}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {data.hiddenCrossSector.length > 0 && (
        <div className="rounded-xl bg-amber-400/[0.06] p-3">
          <h3 className="text-[11px] font-semibold text-[var(--amber-text)]">Hidden cross-sector linkages</h3>
          <ul className="mt-1.5 space-y-1">
            {data.hiddenCrossSector.slice(0, 3).map((h) => (
              <li key={h.factorId} className="break-words text-[11px] leading-relaxed text-amber-100/90">
                <span className="font-medium">{h.label}</span> · {money.format(h.exposureInr)} across {h.symbols.join(", ")}
                <span className="text-[var(--amber-text)]"> (broker labels: {h.brokerSectors.join(", ")})</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-sub">Macro shock simulator</h3>
        <p className="mt-0.5 text-[10px] text-dim">Expand any shock to see every holding behind the number.</p>
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          {data.scenarios.map((s) => (
            <ScenarioCard key={s.id} scenario={s} />
          ))}
        </div>
      </div>

      {data.uncovered.length > 0 && (
        <p className="break-words text-[10px] leading-relaxed text-dim">
          <span className="font-medium text-sub">Not yet mapped:</span>{" "}
          {data.uncovered.map((u) => u.symbol).join(", ")} — {money.format(data.totals.uncoveredValue)}. No edge is invented for these.
        </p>
      )}
    </div>
  );
}

export function ScenarioCard({ scenario }: { scenario: Scenario }) {
  const dirTone =
    scenario.netDirection === "loss"
      ? "text-[var(--rose-text)]"
      : scenario.netDirection === "gain"
        ? "text-[var(--emerald-text)]"
        : scenario.netDirection === "mixed"
          ? "text-[var(--amber-text)]"
          : "text-sub";
  const losers = scenario.affected.filter((a) => a.impactInr < 0);
  const winners = scenario.affected.filter((a) => a.impactInr > 0);
  const lossInr = losers.reduce((s, a) => s + a.impactInr, 0);
  const gainInr = winners.reduce((s, a) => s + a.impactInr, 0);
  return (
    <details className="group min-w-0 rounded-xl surface-subtle px-3 py-2.5">
      <summary className="cursor-pointer list-none">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="break-words text-[11px] font-medium text-main">{scenario.label}</span>
            <span className="ml-1 text-[10px] text-dim">{scenario.shockLabel}</span>
          </div>
          <span className={`money shrink-0 text-[11px] font-semibold ${dirTone}`}>
            {scenario.impactInr >= 0 ? "+" : "−"}
            {money.format(Math.abs(scenario.impactInr))}
            <span aria-hidden className="ml-1 inline-block text-dim transition group-open:rotate-180">▾</span>
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-dim">
          <span>
            {scenario.affected.length} holding{scenario.affected.length === 1 ? "" : "s"} ·{" "}
            {money.format(scenario.exposedInr)} exposed
          </span>
          <span className="money">{scenario.impactPctOfPortfolio.toFixed(2)}% of total</span>
        </div>
        {(losers.length > 0 || winners.length > 0) && (
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-[10px]">
            {losers.length > 0 && (
              <span className="text-[var(--rose-text)]/80">
                {losers.length} hurt · −{money.format(Math.abs(lossInr))}
              </span>
            )}
            {winners.length > 0 && (
              <span className="text-[var(--emerald-text)]/80">
                {winners.length} helped · +{money.format(gainInr)}
              </span>
            )}
          </div>
        )}
      </summary>
      <ul className="mt-2 space-y-2 border-t border-[var(--border-hairline)] pt-2">
        {scenario.affected.slice(0, 8).map((a) => (
          <li key={a.symbol} className="min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px] text-sub">{a.symbol}</span>
              <span className={`money shrink-0 text-[11px] ${a.impactInr >= 0 ? "text-[var(--emerald-text)]" : "text-[var(--rose-text)]"}`}>
                {a.impactInr >= 0 ? "+" : "−"}{money.format(Math.abs(a.impactInr))}
              </span>
            </div>
            <p className="text-[10px] text-dim">
              {a.factorLabel} · {a.polarity} · {a.basis === "disclosed_mix" ? `${a.basis.replace("_", " ")}` : a.basis.replaceAll("_", " ")}
            </p>
            <details className="mt-1">
              <summary className="cursor-pointer text-[10px] text-sub">
                [{a.docId} · Page {a.pageNumber}] quote
              </summary>
              <p className="mt-1 break-words border-l border-[var(--border-hairline)] pl-2 text-[10px] leading-relaxed text-sub">
                “{a.quote}”
              </p>
            </details>
          </li>
        ))}
      </ul>
    </details>
  );
}
