"use client";

import { useMemo, useState } from "react";
import type { RiskReport } from "@/lib/types";
import type { AnalyzeResponse, ScanState } from "@/lib/uiTypes";
import { money } from "../ui";
import { Badge } from "./shared";
import { money2, pctFmt, signedMoney, tone } from "../format";

type Filter = "all" | "equities" | "etfs" | "flagged" | "unindexed";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "equities", label: "Equities" },
  { id: "etfs", label: "ETFs" },
  { id: "flagged", label: "Flagged" },
  { id: "unindexed", label: "Unindexed" },
];

type AlertRow = {
  severity: "high" | "watch" | "info";
  label: string;
  text: string;
};

type SurveillanceRow = NonNullable<RiskReport["surveillance"]>["rows"][number];

function buildAlerts(risk: RiskReport): AlertRow[] {
  const out: AlertRow[] = [];

  for (const row of (risk.surveillance?.rows ?? []).slice(0, 2)) {
    out.push({
      severity: "high",
      label: row.reason,
      text: `${row.symbol} · ${money.format(row.currentValue)} (${row.weightPct.toFixed(2)}%) · ${row.category}`,
    });
  }

  const needs = risk.triage.find((t) => t.bucket === "Needs Attention");
  for (const item of needs?.items.slice(0, 2) ?? []) {
    out.push({ severity: "high", label: "Needs attention", text: item });
  }

  const watch = risk.triage.find((t) => t.bucket === "Watch Closely");
  for (const item of watch?.items.slice(0, 2) ?? []) {
    out.push({ severity: "watch", label: "Watch closely", text: item });
  }

  for (const flag of risk.flags.filter((f) => f.severity !== "info").slice(0, 2)) {
    out.push({ severity: flag.severity, label: "Flag", text: flag.message });
  }

  const seen = new Set<string>();
  return out
    .filter((row) => {
      const key = row.text.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 4);
}

export function OverviewTab({
  data,
  scan,
  newlyIndexed,
  scanning,
  onScan,
  onOpen,
}: {
  data: AnalyzeResponse;
  scan: Record<string, ScanState>;
  newlyIndexed: Set<string>;
  scanning: boolean;
  onScan: (ticker: string) => void;
  onOpen: (ticker: string) => void;
}) {
  const { holdings, risk, meta } = data;
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");

  const surveillance = useMemo(() => {
    const map = new Map<string, SurveillanceRow>();
    for (const row of risk.surveillance?.rows ?? []) map.set(row.symbol.toUpperCase(), row);
    return map;
  }, [risk.surveillance]);

  const alerts = useMemo(() => buildAlerts(risk), [risk]);

  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return holdings.filter((h) => {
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
    });
  }, [holdings, filter, query, surveillance, newlyIndexed]);

  return (
    <div className="space-y-4">
      {alerts.length > 0 && (
        <section className="rounded-2xl border border-white/10 bg-[#121821] p-3.5 sm:p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Priority alerts</h2>
            <span className="text-[10px] text-slate-500">Deterministic · highest severity first</span>
          </div>
          <ul className="mt-2 divide-y divide-white/5">
            {alerts.map((a) => (
              <li key={`${a.label}-${a.text}`} className="flex min-w-0 items-start gap-2 py-1.5">
                <span
                  className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                    a.severity === "high"
                      ? "bg-rose-400/10 text-rose-300"
                      : a.severity === "watch"
                        ? "bg-amber-400/10 text-amber-300"
                        : "bg-white/5 text-slate-400"
                  }`}
                >
                  {a.label}
                </span>
                <span className="min-w-0 break-words text-[11px] leading-relaxed text-slate-300">{a.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
          <h2 className="text-sm font-semibold text-slate-100">Holdings</h2>
          <span className="text-[11px] text-slate-500">
            {rows.length} of {holdings.length} shown
          </span>
        </div>

        <div className="no-print mb-2 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-wrap gap-1" role="group" aria-label="Filter holdings">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                aria-pressed={filter === f.id}
                className={`min-h-8 rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                  filter === f.id
                    ? "bg-emerald-400 text-slate-950"
                    : "border border-white/10 bg-white/5 text-slate-300 hover:text-slate-100"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search ticker or sector"
            aria-label="Search holdings"
            className="min-h-8 min-w-0 flex-1 rounded-lg border border-white/10 bg-[#0B0F14] px-2.5 py-1 text-[11px] text-slate-200 outline-none transition focus:border-emerald-400/60"
          />
        </div>

        <div className="md:overflow-hidden md:rounded-2xl md:border md:border-white/10 md:bg-[#121821]">
          <div className="hidden grid-cols-[1.7fr_0.9fr_1.1fr_0.7fr_auto] gap-3 border-b border-white/10 px-4 py-2.5 text-[11px] font-medium uppercase tracking-wide text-slate-500 md:grid">
            <span>Holding</span>
            <span className="text-right">Value</span>
            <span className="text-right">P&amp;L</span>
            <span className="text-right">Weight</span>
            <span className="w-28 text-right">Action</span>
          </div>

          {rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-slate-500">
              No holding matches this filter. Clear the search or switch the filter.
            </p>
          ) : (
            <ul className="space-y-2.5 md:space-y-0 md:divide-y md:divide-white/10">
              {rows.map((h) => {
                const key = h.symbol.toUpperCase();
                const surv = surveillance.get(key);
                const state = scan[h.symbol] ?? undefined;
                const isIndexed = h.indexed || newlyIndexed.has(h.symbol) || state === "indexed";
                return (
                  <li
                    key={h.symbol}
                    className="rounded-2xl border border-white/10 bg-[#121821] p-3.5 md:rounded-none md:border-0 md:p-0"
                  >
                    <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-[1.7fr_0.9fr_1.1fr_0.7fr_auto] md:items-center md:px-4 md:py-2.5">
                      <div className="col-span-2 min-w-0 md:col-span-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-slate-100">{h.symbol}</span>
                          {h.isEtf && <Badge tone="etf">ETF</Badge>}
                          {surv && (surv.reason === "T2T series" ? (
                            <Badge tone="t2t">T2T</Badge>
                          ) : (
                            <Badge tone="asm">ASM</Badge>
                          ))}
                          {!h.isEtf &&
                            (isIndexed ? (
                              <Badge tone="indexed">Indexed</Badge>
                            ) : state === "scanning" || state === "queued" ? (
                              <Badge tone="scan">Scanning</Badge>
                            ) : state === "no_filing" ? (
                              <Badge tone="unindexed">No filing</Badge>
                            ) : state === "failed" ? (
                              <Badge tone="unindexed">Scan failed</Badge>
                            ) : (
                              <Badge tone="neutral">Not indexed</Badge>
                            ))}
                        </div>
                        <p className="mt-0.5 break-words text-[11px] text-slate-500">
                          <span className="uppercase tracking-wide">{h.sector}</span> · {h.qty} qty · avg{" "}
                          <span className="money">{money2.format(h.avgPrice)}</span>
                        </p>
                      </div>

                      <div className="min-w-0 text-[11px] md:text-right">
                        <span className="block text-[10px] uppercase tracking-wide text-slate-500 md:hidden">
                          Value
                        </span>
                        <span className="money text-slate-300">{money.format(h.currentValue)}</span>
                        <span className="money block text-[10px] text-slate-500">
                          {h.weightPct.toFixed(2)}%
                        </span>
                      </div>

                      <div className={`min-w-0 text-[11px] md:text-right ${tone(h.pnl)}`}>
                        <span className="block text-[10px] uppercase tracking-wide text-slate-500 md:hidden">
                          P&amp;L
                        </span>
                        <span className="money">{signedMoney(h.pnl, money)}</span>
                        <span className="money block text-[10px]">({pctFmt(h.pnlPct)})</span>
                      </div>

                      <div className="hidden min-w-0 text-[11px] md:block md:text-right">
                        <span className="money text-slate-300">{h.weightPct.toFixed(2)}%</span>
                      </div>

                      <div className="col-span-2 mt-0.5 md:col-span-1 md:mt-0 md:w-28 md:text-right">
                        {h.isEtf ? (
                          <span className="text-[10px] text-slate-500">No earnings call</span>
                        ) : isIndexed ? (
                          <button
                            onClick={() => onOpen(h.symbol)}
                            className="min-h-9 w-full rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-300 md:w-auto"
                          >
                            Deep Dive →
                          </button>
                        ) : state === "scanning" || state === "queued" ? (
                          <span className="text-[10px] text-emerald-300/80">Scanning…</span>
                        ) : state === "no_filing" ? (
                          <span className="text-[10px] text-amber-300/80">No filing found</span>
                        ) : state === "failed" ? (
                          <span className="text-[10px] text-rose-300/80">Scan failed</span>
                        ) : (
                          <button
                            onClick={() => onScan(h.symbol)}
                            disabled={scanning}
                            className="min-h-9 w-full rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50 md:w-auto"
                          >
                            Scan
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {meta.warnings.length > 0 && (
          <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-amber-300/90">
            {meta.warnings.map((w) => (
              <li key={w} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        )}
      </section>

      <WealthDrivers risk={risk} />
    </div>
  );
}

function WealthDrivers({ risk }: { risk: RiskReport }) {
  return (
    <details className="group rounded-2xl border border-white/10 bg-[#121821] p-3.5 sm:p-4">
      <summary className="flex cursor-pointer select-none flex-wrap items-baseline justify-between gap-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
        <span>Wealth drivers vs sub-2% noise</span>
        <span className="text-[10px] font-normal normal-case tracking-normal text-slate-500">
          {risk.wealthDrivers.top.length} driver{risk.wealthDrivers.top.length === 1 ? "" : "s"} ·{" "}
          {risk.wealthDrivers.noise.length} under 2% · expand
        </span>
      </summary>
      <p className="mt-2 text-[10px] text-slate-500">Absolute P&amp;L contribution, not a forecast.</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        {risk.wealthDrivers.top.map((d) => (
          <div key={d.symbol} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] px-3 py-2">
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-xs font-semibold text-slate-200">{d.symbol}</span>
              <span className={`money shrink-0 text-[11px] ${tone(d.pnl)}`}>{signedMoney(d.pnl, money)}</span>
            </div>
            <p className="money mt-0.5 text-[10px] text-slate-500">
              {d.contributionPct.toFixed(1)}% of absolute P&amp;L · {d.weightPct.toFixed(1)}% weight
            </p>
          </div>
        ))}
      </div>
      <p className="mt-2 break-words text-[11px] leading-relaxed text-slate-500">
        {risk.wealthDrivers.note}
        {risk.wealthDrivers.noise.length > 0
          ? ` ${risk.wealthDrivers.noise.length} holding${risk.wealthDrivers.noise.length === 1 ? "" : "s"} sit under 2% (${risk.wealthDrivers.noise
              .slice(0, 4)
              .map((n) => n.symbol)
              .join(", ")}${risk.wealthDrivers.noise.length > 4 ? "…" : ""}).`
          : ""}
      </p>
      <p className="money mt-2 break-words border-t border-white/10 pt-2 text-[10px] leading-relaxed text-slate-500">
        HHI {risk.concentration.hhi.toFixed(3)} ({risk.concentration.band}) · top sector{" "}
        {risk.concentration.topSector} {risk.concentration.topSectorWeightPct.toFixed(1)}% · top-2 stocks{" "}
        {risk.concentration.top2StockConcentrationPct.toFixed(1)}% · a −15% move in{" "}
        {risk.stress15Pct.worstSector} costs {money.format(risk.stress15Pct.lossInr)} (
        {risk.stress15Pct.lossPctOfPortfolio.toFixed(2)}% of total)
      </p>
    </details>
  );
}
