"use client";

import { useMemo, useState } from "react";
import type { ContagionResult } from "@/lib/contagionEngine";
import type { RiskReport } from "@/lib/types";
import { SECTOR_COLORS, compactInr } from "../format";

type Mode = "sector" | "cluster";

interface Slice {
  label: string;
  pct: number;
  value: number;
  count: number;
}

const OTHERS_COLOR = "#94a3b8";

function topFourPlusOthers(rows: Slice[]): Slice[] {
  const sorted = [...rows].sort((a, b) => b.pct - a.pct);
  if (sorted.length <= 5) return sorted;
  const top = sorted.slice(0, 4);
  const rest = sorted.slice(4);
  return [
    ...top,
    {
      label: "Others",
      pct: Math.round(rest.reduce((s, r) => s + r.pct, 0) * 100) / 100,
      value: rest.reduce((s, r) => s + r.value, 0),
      count: rest.reduce((s, r) => s + r.count, 0),
    },
  ];
}

function Donut({ slices, total, holdings }: { slices: Slice[]; total: number; holdings: number }) {
  const displayTotal = slices.reduce((s, x) => s + Math.max(0, x.pct), 0);
  let cursor = 0;
  const stops = slices.map((slice, i) => {
    const share = displayTotal > 0 ? (Math.max(0, slice.pct) / displayTotal) * 100 : 0;
    const from = cursor;
    cursor += share;
    const color =
      slice.label === "Others" || slice.label === "Unclassified"
        ? OTHERS_COLOR
        : SECTOR_COLORS[i % SECTOR_COLORS.length];
    return `${color} ${from.toFixed(2)}% ${cursor.toFixed(2)}%`;
  });
  const label = slices
    .map((s) => `${s.label} ${s.pct.toFixed(1)}%`)
    .join(", ");

  return (
    <div
      className="relative mx-auto aspect-square w-full max-w-[176px] rounded-full"
      style={{ background: `conic-gradient(${stops.join(", ")})` }}
      role="img"
      aria-label={`Allocation: ${label}`}
    >
      <div className="absolute inset-[21%] flex flex-col items-center justify-center rounded-full bg-[var(--bg-surface)] text-center">
        <span className="money px-2 text-[15px] font-semibold leading-tight text-main">{compactInr(total)}</span>
        <span className="mt-0.5 text-[10px] text-dim">
          {holdings} holding{holdings === 1 ? "" : "s"}
        </span>
      </div>
    </div>
  );
}

/**
 * Allocation donut with two honest lenses: broker sectors (shares of equity)
 * and filing-backed economic clusters (exposure can overlap, so the ring is
 * normalised and the legend keeps the true percentages).
 */
export function AllocationCard({
  risk,
  contagion,
  contagionLoading,
  totalValue,
  holdingsCount,
  onNavigate,
}: {
  risk: RiskReport;
  contagion: ContagionResult | null;
  contagionLoading: boolean;
  totalValue: number;
  holdingsCount: number;
  onNavigate?: () => void;
}) {
  const [mode, setMode] = useState<Mode>("sector");

  const sectorSlices = useMemo<Slice[]>(
    () =>
      risk.sectors.map((s) => ({
        label: s.sector,
        pct: s.weightOfEquityPct,
        value: s.currentValue,
        count: s.holdingsCount,
      })),
    [risk.sectors],
  );

  const clusterSlices = useMemo<Slice[]>(() => {
    if (!contagion) return [];
    // The contagion view is deliberately overlapping (one holding can sit in
    // several macro factors). An allocation ring cannot be overlapping, so each
    // holding is counted once: under the cluster where it carries the largest
    // filing-backed exposure. Anything with no edge lands in Unclassified.
    const primary = new Map<string, { label: string; value: number }>();
    for (const cluster of contagion.clusters) {
      for (const holding of cluster.holdings) {
        const current = primary.get(holding.symbol);
        if (!current || holding.exposureInr > current.value) {
          primary.set(holding.symbol, { label: cluster.label, value: holding.exposureInr });
        }
      }
    }
    const byLabel = new Map<string, Slice>();
    let mappedValue = 0;
    for (const { label, value } of primary.values()) {
      mappedValue += value;
      const row = byLabel.get(label) ?? { label, pct: 0, value: 0, count: 0 };
      row.value += value;
      row.count += 1;
      byLabel.set(label, row);
    }
    const unclassifiedValue = Math.max(0, totalValue - mappedValue);
    const unclassifiedCount = Math.max(0, holdingsCount - primary.size);
    if (unclassifiedValue > totalValue * 0.005 || unclassifiedCount > 0) {
      byLabel.set("Unclassified", {
        label: "Unclassified",
        pct: 0,
        value: unclassifiedValue,
        count: unclassifiedCount,
      });
    }
    return [...byLabel.values()].map((row) => ({
      ...row,
      pct: totalValue > 0 ? Math.round((row.value / totalValue) * 10000) / 100 : 0,
    }));
  }, [contagion, totalValue, holdingsCount]);

  const rows = topFourPlusOthers(mode === "sector" ? sectorSlices : clusterSlices);
  const unavailable = mode === "cluster" && !contagion && !contagionLoading;

  return (
    <section className="surface-card flex min-w-0 flex-col rounded-2xl p-4 sm:p-5" aria-label="Allocation">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight text-main">Allocation</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-sub">
            {mode === "sector" ? "Broker sector tags, share of equity" : "Largest filing-backed cluster per holding"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--bg-subtle)] p-0.5" role="group" aria-label="Allocation lens">
          <button
            type="button"
            onClick={() => setMode("sector")}
            aria-pressed={mode === "sector"}
            className={`rounded-full px-2.5 py-1 text-[10px] font-medium transition ${
              mode === "sector" ? "bg-[var(--bg-surface)] text-main shadow-[var(--shadow-card)]" : "text-sub hover:text-main"
            }`}
          >
            Sector
          </button>
          <button
            type="button"
            onClick={() => setMode("cluster")}
            aria-pressed={mode === "cluster"}
            className={`rounded-full px-2.5 py-1 text-[10px] font-medium transition ${
              mode === "cluster" ? "bg-[var(--bg-surface)] text-main shadow-[var(--shadow-card)]" : "text-sub hover:text-main"
            }`}
          >
            True economic cluster
          </button>
        </div>
      </div>

      {unavailable ? (
        <div className="mt-4 flex min-h-[176px] flex-col items-center justify-center text-center">
          <p className="max-w-[220px] text-[11px] leading-relaxed text-dim">
            No filing-backed dependency graph is stored for these holdings yet, so no economic cluster is shown.
          </p>
          {onNavigate && (
            <button
              type="button"
              onClick={onNavigate}
              className="mt-2 text-[11px] font-medium text-sub hover:text-main"
            >
              Open hidden risks →
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-1 items-center gap-4 sm:grid-cols-[176px_1fr]">
            <Donut slices={rows} total={totalValue} holdings={holdingsCount} />
            <ul className="min-w-0 space-y-1.5">
              {rows.map((row, i) => (
                <li key={`${row.label}-${i}`} className="flex min-w-0 items-center gap-2 text-[11px]">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{
                      background:
                        row.label === "Others" || row.label === "Unclassified"
                          ? OTHERS_COLOR
                          : SECTOR_COLORS[i % SECTOR_COLORS.length],
                    }}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 break-words text-sub leading-snug" title={row.label}>
                    {row.label}
                  </span>
                  <span className="money shrink-0 font-medium text-main">{row.pct.toFixed(1)}%</span>
                  <span className="money w-6 shrink-0 text-right text-[10px] text-dim">{row.count}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="mt-3 text-[10px] leading-relaxed text-dim">
            {mode === "sector"
              ? "Sector shares use equity holdings as the denominator; ETFs are excluded."
              : "Each holding is counted once, under its largest filing-backed cluster. Hidden risks shows the overlapping exposures in full."}
          </p>
        </>
      )}
    </section>
  );
}
