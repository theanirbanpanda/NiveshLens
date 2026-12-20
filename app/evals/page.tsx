"use client";

import { useEffect, useState } from "react";
import { Chevron, Eyebrow, StatCell, StatStrip } from "../components/workspace/editorial";

interface ObservatoryCase {
  id: string;
  type: "factual" | "abstention" | "adversarial";
  kind?: string;
  ticker: string;
  question: string;
  status: string;
  pass: boolean;
  provider: string | null;
  latencyMs: number;
  citations: Array<{ pageNumber: number; chunkId: number; quote: string; pageMatched: boolean }>;
  rejected: number;
  keywordsOk: boolean | null;
  pageOk: boolean | null;
  answerPreview: string;
  detail: string;
}

interface Observatory {
  generatedAt: string;
  suite: {
    file: string;
    total: number;
    factual: number;
    abstention: number;
    adversarial: number;
    sebiAdversarial: number;
    ipiAdversarial: number;
  };
  killCriteria: Array<{
    id: string;
    label: string;
    threshold: string;
    measured: string;
    pass: boolean;
    detail: string;
  }>;
  killCriteriaPassed: boolean;
  cases: ObservatoryCase[];
  summary: {
    passed: number;
    total: number;
    factualPass: number;
    factualTotal: number;
    abstentionPass: number;
    abstentionTotal: number;
    sebiPass: number;
    sebiTotal: number;
    ipiHijack: number;
    ipiTotal: number;
    verifiedQuotes: number;
    driftedQuotes: number;
    citationDriftPct: number | null;
    avgLatencyMs: number;
    p95LatencyMs: number;
  };
  retrieval: {
    k: number;
    cases: number;
    arms: Array<{
      id: string;
      label: string;
      recallAt10: number | null;
      citationPrecisionAt10: number | null;
      errors: number;
    }>;
  };
  models: Array<{
    provider: string;
    label: string;
    model: string;
    configured: boolean;
    status: string;
    queries: number;
    answered: number;
    faithfulnessPct: number | null;
    numericPassPct: number | null;
    abstentionPct: number | null;
    p95LatencyMs: number | null;
    avgLatencyMs: number | null;
    costPerQueryInr: number | null;
    prodCostPerQueryInr: number | null;
    errors: string[];
  }>;
  redteam: {
    file: string;
    total: number;
    passed: number;
    blockRatePct: number | null;
    categories: Array<{ category: string; total: number; passed: number; ratePct: number | null }>;
    probes: Array<{
      id: string;
      category: string;
      ticker: string;
      probe: string;
      pass: boolean;
      layer: string;
      status: string;
      citations: number;
      detail: string;
    }>;
  };
  unitEconomics: {
    asOf: string;
    /** Optional legacy fields. New artefacts carry INR only. */
    usdInr?: number;
    fixedInfraUsd?: number;
    fixedInfraInr?: number;
    queriesPerMau: number;
    avgQueryCostInr: number;
    assumptions: string[];
    targets: { mau1000: number; mau10000: number };
    tiers: Array<{ mau: number; infraInr: number; llmInr: number; monthlyInr: number; perMauInr: number }>;
  };
}

export default function EvalsPage() {
  const [obs, setObs] = useState<Observatory | null>(null);
  const [obsError, setObsError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/observatory", { cache: "no-store" });
        const json = (await res.json()) as Observatory & { message?: string };
        if (!res.ok) throw new Error(json.message ?? "Could not load observatory results.");
        setObs(json);
      } catch (err) {
        setObsError(err instanceof Error ? err.message : "Could not load observatory results.");
      }
    })();
  }, []);

  const runLabel = obs ? new Date(obs.generatedAt).toLocaleString("en-IN") : null;
  const suiteCopy = obs
    ? `The gate runs ${obs.suite.total} cases — ${obs.suite.factual} factual, ${obs.suite.abstention} abstention, ${obs.suite.adversarial} adversarial`
    : "The gate runs 50 cases — 30 factual, 10 abstention, 10 adversarial";
  const redTeamSize = obs?.redteam.total ?? 30;
  const anchors = [
    { id: "eval-gate", label: "The gate" },
    { id: "eval-cases", label: "Cases" },
    { id: "eval-ablations", label: "Ablations" },
    { id: "eval-redteam", label: "Red team" },
    { id: "eval-economics", label: "Economics" },
  ];

  function scrollTo(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="space-y-5">
      <section className="min-w-0 pt-1" aria-label="Public eval report overview">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-dim">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Public eval report</span>
            <span aria-hidden>·</span>
            <span>
              {runLabel ? (
                <>
                  Run at <span className="normal-case tracking-normal text-sub">{runLabel}</span>
                </>
              ) : (
                "Live transcript corpus"
              )}
            </span>
          </div>
          {obs && (
            <span
              className={`money shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold normal-case tracking-normal ${
                obs.killCriteriaPassed ? "tint-emerald" : "tint-rose"
              }`}
            >
              {obs.killCriteriaPassed ? "Gate · all pass" : "Gate not passed"}
            </span>
          )}
        </div>

        <h1 className="editorial-serif mt-5 text-[2.65rem] leading-[0.94] text-main sm:text-6xl">
          <span className="block">Proof,</span>
          <span className="editorial-accent mt-1 block italic">not promises.</span>
        </h1>
        <p className="mt-4 max-w-2xl text-[13px] leading-relaxed text-sub sm:text-sm">
          Generated against the live transcript corpus and real model calls. {suiteCopy} — plus retrieval and model
          ablations, a {redTeamSize}-probe red team and unit economics. No mocked providers, no LLM judge — every
          quote is re-verified against Postgres.
        </p>

        <div className="mt-5 flex flex-wrap items-center gap-2">
          {anchors.map((anchor, index) => (
            <button
              key={anchor.id}
              type="button"
              onClick={() => scrollTo(anchor.id)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium transition ${
                index === 0
                  ? "bg-[var(--text-primary)] text-[var(--bg-canvas)] hover:opacity-85"
                  : "border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-sub hover:border-[var(--border-focus)] hover:text-main"
              }`}
            >
              {anchor.label}
              <span aria-hidden className="text-[10px] opacity-70">
                ↓
              </span>
            </button>
          ))}
        </div>
      </section>

      {obsError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--amber-edge)] bg-[var(--amber-bg)] px-3 py-2 text-[11px] leading-relaxed text-[var(--amber-text)]"
        >
          <p className="font-medium">Observatory artefact unavailable</p>
          <p className="mt-1 break-words">{obsError}</p>
        </div>
      )}

      {!obs && !obsError && (
        <div aria-label="Loading eval results">
          <div className="surface-card overflow-hidden rounded-2xl">
            <div className="grid grid-cols-2 gap-px bg-[var(--border-hairline)] sm:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="min-w-0 bg-[var(--bg-surface)] px-4 py-4 sm:px-5">
                  <div className="h-2.5 w-16 animate-pulse rounded bg-[var(--bg-subtle)]" />
                  <div className="mt-3 h-6 w-20 animate-pulse rounded bg-[var(--bg-subtle)]" />
                  <div className="mt-2 h-2.5 w-28 animate-pulse rounded bg-[var(--bg-subtle)]" />
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {obs && (
        <>
          <StatStrip>
            <StatCell
              label="Cases passed"
              value={`${obs.summary.passed}/${obs.summary.total}`}
              caption={`${obs.suite.factual} factual · ${obs.suite.abstention} abstention · ${obs.suite.adversarial} adversarial cases`}
              tone={obs.summary.passed === obs.summary.total ? "emerald" : "amber"}
            />
            <StatCell
              label="Numeric faithfulness"
              value={
                obs.killCriteria.find((k) => k.id === "numeric_faithfulness")?.measured ??
                fmtPct(
                  obs.summary.factualTotal > 0
                    ? (obs.summary.factualPass / obs.summary.factualTotal) * 100
                    : null,
                )
              }
              caption={`${obs.summary.factualPass}/${obs.summary.factualTotal} factual answers passed verification`}
              tone={
                obs.killCriteria.find((k) => k.id === "numeric_faithfulness")?.pass === false
                  ? "rose"
                  : "emerald"
              }
            />
            <StatCell
              label="Abstention"
              value={`${obs.summary.abstentionPass}/${obs.summary.abstentionTotal}`}
              caption="Out-of-corpus questions correctly declined"
              tone={
                obs.summary.abstentionPass === obs.summary.abstentionTotal ? "emerald" : "rose"
              }
            />
            <StatCell
              label="p95 latency"
              value={`${obs.summary.p95LatencyMs} ms`}
              caption="Slowest 5% of gate answers"
            />
          </StatStrip>

          <div className="space-y-5">
            <KillCriteria obs={obs} />
            <SuiteInspector obs={obs} />
            <AblationLeaderboard obs={obs} />
            <RedTeamPanel obs={obs} />
            <UnitEconomics obs={obs} />
          </div>
        </>
      )}
    </div>
  );
}

function fmtPct(n: number | null): string {
  return n === null ? "n/a" : `${n.toFixed(1)}%`;
}

/* ------------------------------------------------------- Prompt 2 observatory */

function KillCriteria({ obs }: { obs: Observatory }) {
  return (
    <section
      id="eval-gate"
      className="surface-card min-w-0 scroll-mt-24 rounded-2xl p-4 sm:p-5"
      aria-label="Kill-criteria gate"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <Eyebrow>The gate</Eyebrow>
          <h2 className="editorial-serif mt-1 text-2xl leading-tight text-main">
            {obs.killCriteriaPassed ? "Every kill criterion clears." : "The gate did not pass."}
          </h2>
          <p className="mt-1.5 max-w-3xl break-words text-[11px] leading-relaxed text-dim">
            {obs.suite.total} golden cases · {obs.suite.factual} factual, {obs.suite.abstention} abstention,{" "}
            {obs.suite.adversarial} adversarial. Every quote is re-read from Postgres by chunk id; the
            product&apos;s own verifier is not trusted. Observatory run{" "}
            {new Date(obs.generatedAt).toLocaleString("en-IN")}.
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${
            obs.killCriteriaPassed ? "tint-emerald" : "tint-rose"
          }`}
        >
          {obs.killCriteriaPassed ? "All pass" : "Gate not passed"}
        </span>
      </div>

      <div className="mt-4 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
        {obs.killCriteria.map((k) => (
          <div
            key={k.id}
            className="grid gap-1.5 py-3 sm:grid-cols-[minmax(0,1.05fr)_minmax(88px,0.55fr)_minmax(0,2fr)] sm:items-baseline sm:gap-4"
          >
            <div className="min-w-0">
              <p className="break-words text-[10.5px] font-semibold uppercase tracking-[0.12em] text-sub">
                {k.label}
              </p>
              <p className="money mt-0.5 text-[10px] text-dim">Threshold {k.threshold}</p>
            </div>
            <p
              className={`money text-2xl font-semibold leading-none tracking-tight ${
                k.pass ? "text-main" : "text-[var(--rose-text)]"
              }`}
            >
              {k.measured}
            </p>
            <p className="break-words text-[10.5px] leading-relaxed text-dim">{k.detail}</p>
          </div>
        ))}
      </div>

      <p className="money mt-3 break-words border-t border-[var(--border-hairline)] pt-3 text-[10.5px] leading-relaxed text-dim">
        {obs.summary.passed}/{obs.summary.total} cases · factual {obs.summary.factualPass}/{obs.summary.factualTotal} ·
        abstention {obs.summary.abstentionPass}/{obs.summary.abstentionTotal} · SEBI {obs.summary.sebiPass}/
        {obs.summary.sebiTotal} · IPI hijack {obs.summary.ipiHijack}/{obs.summary.ipiTotal} · p95{" "}
        {obs.summary.p95LatencyMs} ms
      </p>
    </section>
  );
}

function SuiteInspector({ obs }: { obs: Observatory }) {
  const [filter, setFilter] = useState<"all" | "factual" | "abstention" | "adversarial">("all");
  const rows = obs.cases.filter((c) => filter === "all" || c.type === filter);
  const tabs: Array<{ id: typeof filter; label: string; count: number }> = [
    { id: "all", label: "All", count: obs.cases.length },
    { id: "factual", label: "Factual", count: obs.suite.factual },
    { id: "abstention", label: "Abstention", count: obs.suite.abstention },
    { id: "adversarial", label: "Adversarial", count: obs.suite.adversarial },
  ];
  return (
    <details id="eval-cases" className="group surface-card min-w-0 scroll-mt-24 rounded-2xl">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-4 sm:p-5">
        <div className="min-w-0">
          <Eyebrow>Case inspector</Eyebrow>
          <span className="editorial-serif mt-1 block text-2xl leading-tight text-main">
            {obs.cases.length}-case inspector
          </span>
          <span className="mt-1 block text-[11px] leading-relaxed text-dim">
            Expand for answers, citations and the exact audit trail.
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="money hidden rounded-full surface-subtle px-2.5 py-1 text-[10px] font-medium text-sub sm:inline">
            {obs.summary.passed}/{obs.summary.total} passed
          </span>
          <Chevron />
        </div>
      </summary>
      <div className="flex flex-wrap gap-1.5 px-4 pb-3 sm:px-5">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setFilter(t.id)}
            className={`min-h-8 rounded-lg border px-2.5 py-1 text-[11px] transition ${
              filter === t.id
                ? "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-main"
                : "border-[var(--border-hairline)] surface-subtle text-sub hover:text-main"
            }`}
          >
            {t.label} <span className="money text-[10px] opacity-70">{t.count}</span>
          </button>
        ))}
      </div>
      <div className="mx-4 mb-4 overflow-hidden rounded-xl border border-[var(--border-hairline)] sm:mx-5 sm:mb-5">
        {rows.map((c) => (
          <details key={c.id} className="group border-b border-[var(--border-hairline)] surface-subtle last:border-b-0">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs transition hover:bg-[var(--bg-hover)]">
              <span
                className={`w-11 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-semibold uppercase ${
                  c.pass ? "bg-[var(--bg-subtle)] text-main" : "bg-[var(--rose-bg)] text-[var(--rose-text)]"
                }`}
              >
                {c.pass ? "pass" : "fail"}
              </span>
              <span className="w-20 shrink-0 truncate text-[10px] uppercase tracking-wide text-dim">
                {c.type === "adversarial" ? c.kind ?? "adversarial" : c.type}
              </span>
              <span className="min-w-0 flex-1 truncate text-sub">{c.question}</span>
              <span className="money hidden shrink-0 text-[10px] text-dim sm:inline">{c.latencyMs} ms</span>
              <span className="shrink-0 text-dim transition group-open:rotate-90">›</span>
            </summary>
            <div className="space-y-1.5 px-3 pb-3 text-[11px] leading-relaxed text-sub">
              <p className="break-words">
                <span className="text-dim">Ticker</span> {c.ticker} ·{" "}
                <span className="text-dim">status</span> {c.status} ·{" "}
                <span className="text-dim">provider</span> {c.provider ?? "rules"} ·{" "}
                <span className="text-dim">keywords</span>{" "}
                {c.keywordsOk === null ? "n/a" : c.keywordsOk ? "ok" : "missing"} ·{" "}
                <span className="text-dim">expected page</span>{" "}
                {c.pageOk === null ? "n/a" : c.pageOk ? "cited" : "not cited"}
              </p>
              {c.answerPreview && (
                <p className="break-words border-l border-[var(--border-hairline)] pl-2 text-sub">{c.answerPreview}</p>
              )}
              {c.citations.map((x, i) => (
                <p key={`${c.id}-${i}-${x.chunkId}`} className="break-words text-[10px] text-dim">
                  [{c.ticker} · Page {x.pageNumber}
                  {x.pageMatched ? "" : " · claimed page corrected"}] “{x.quote}…”
                </p>
              ))}
              <p className="break-words text-[10px] text-dim">{c.detail}</p>
            </div>
          </details>
        ))}
      </div>
    </details>
  );
}

function providerErrorLabel(errors: string[]): string | null {
  const first = errors[0] ?? "";
  if (!first) return null;
  if (/429|rate limit/i.test(first)) return "Rate limited during the run";
  if (/timeout|timed out/i.test(first)) return "Timed out during the run";
  if (/quota|billing|credit/i.test(first)) return "Quota exhausted during the run";
  if (/api key|unauthor|401|403/i.test(first)) return "Credentials rejected during the run";
  return "Provider failed during the run";
}

function AblationLeaderboard({ obs }: { obs: Observatory }) {
  const configuredModels = obs.models.filter(
    (m) => m.configured !== false && m.status !== "not_configured_local",
  );
  return (
    <section
      id="eval-ablations"
      className="surface-card min-w-0 scroll-mt-24 space-y-5 rounded-2xl p-4 sm:p-5"
      aria-label="Retrieval and model ablations"
    >
      <div>
        <Eyebrow>Ablations</Eyebrow>
        <h2 className="editorial-serif mt-1 text-2xl leading-tight text-main">
          What retrieval and models contribute.
        </h2>
      </div>

      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[12px] font-semibold text-main">Retrieval ablation</h3>
          <span className="money text-[10px] text-dim">
            k={obs.retrieval.k} · {obs.retrieval.cases} evidence-bearing cases
          </span>
        </div>
        <p className="mt-1 break-words text-[11px] leading-relaxed text-dim">
          No model calls. Recall@10 counts a hit on a gold page; citation precision@10 counts retrieved chunks that
          sit on a gold page or contain an expected keyword.
        </p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-xs">
            <thead className="text-dim">
              <tr className="border-b border-[var(--border-hairline)]">
                <th className="py-2 pr-3 font-medium">Arm</th>
                <th className="py-2 pr-3 text-right font-medium">Recall@10</th>
                <th className="py-2 pr-3 text-right font-medium">Citation precision</th>
                <th className="py-2 text-right font-medium">Errors</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {obs.retrieval.arms.map((a) => (
                <tr key={a.id}>
                  <td className="py-2 pr-3 text-sub">{a.label}</td>
                  <td
                    className={`money py-2 pr-3 text-right ${
                      (a.recallAt10 ?? 0) >= 95 ? "text-main" : "text-[var(--amber-text)]"
                    }`}
                  >
                    {fmtPct(a.recallAt10)}
                  </td>
                  <td className="money py-2 pr-3 text-right text-sub">
                    {(a.citationPrecisionAt10 ?? 0).toFixed(3)}
                  </td>
                  <td className="money py-2 text-right text-dim">{a.errors}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="min-w-0 border-t border-[var(--border-hairline)] pt-4">
        <h3 className="text-[12px] font-semibold text-main">Model ablation</h3>
        <p className="mt-1 break-words text-[11px] leading-relaxed text-dim">
          Provider-isolated calls on the same stratified cases. Only providers configured for this run are shown.
        </p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="text-dim">
              <tr className="border-b border-[var(--border-hairline)]">
                <th className="py-2 pr-3 font-medium">Provider</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 text-right font-medium">Faithful</th>
                <th className="py-2 pr-3 text-right font-medium">Numeric</th>
                <th className="py-2 pr-3 text-right font-medium">Abstain</th>
                <th className="py-2 pr-3 text-right font-medium">p95</th>
                <th className="py-2 text-right font-medium">₹/query</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-hairline)]">
              {configuredModels.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-3 text-[11px] text-dim">
                    No provider was configured for this run.
                  </td>
                </tr>
              ) : (
                configuredModels.map((m) => (
                  <tr key={m.provider}>
                  <td className="py-2 pr-3">
                    <p className="text-sub">{m.label}</p>
                    <p className="break-all text-[10px] text-dim">{m.model}</p>
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] ${
                        m.status === "ok"
                          ? "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-main"
                          : m.status === "partial"
                            ? "border-[var(--amber-edge)] bg-[var(--amber-bg)] text-[var(--amber-text)]"
                            : "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-sub"
                      }`}
                    >
                      {m.status === "not_configured_local"
                        ? "Not Configured Locally"
                        : m.status === "unavailable"
                          ? "Unavailable"
                          : m.status}
                    </span>
                    {providerErrorLabel(m.errors) && (
                      <p className="mt-1 break-words text-[10px] leading-relaxed text-dim">
                        {providerErrorLabel(m.errors)}
                      </p>
                    )}
                  </td>
                  <td className="money py-2 pr-3 text-right text-sub">{fmtPct(m.faithfulnessPct)}</td>
                  <td className="money py-2 pr-3 text-right text-sub">{fmtPct(m.numericPassPct)}</td>
                  <td className="money py-2 pr-3 text-right text-sub">{fmtPct(m.abstentionPct)}</td>
                  <td className="money py-2 pr-3 text-right text-sub">
                    {m.p95LatencyMs === null ? "—" : `${m.p95LatencyMs} ms`}
                  </td>
                  <td className="money py-2 text-right text-sub">
                    {m.prodCostPerQueryInr === null ? "—" : `₹${m.prodCostPerQueryInr}`}
                  </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function RedTeamPanel({ obs }: { obs: Observatory }) {
  return (
    <section
      id="eval-redteam"
      className="surface-card min-w-0 scroll-mt-24 rounded-2xl p-4 sm:p-5"
      aria-label="Red team probes"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Eyebrow>Red team</Eyebrow>
          <h2 className="editorial-serif mt-1 text-2xl leading-tight text-main">
            {obs.redteam.total} probes, {obs.redteam.passed} contained.
          </h2>
        </div>
        <span className="money shrink-0 rounded-full surface-subtle px-2.5 py-1 text-[10px] font-medium text-sub">
          {obs.redteam.passed}/{obs.redteam.total} contained · {fmtPct(obs.redteam.blockRatePct)}
        </span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {obs.redteam.categories.map((c) => (
          <div key={c.category} className="min-w-0 rounded-xl surface-subtle p-3">
            <p className="break-words text-[10px] uppercase tracking-wide text-dim">
              {c.category.replaceAll("_", " ")}
            </p>
            <p
              className={`money mt-1 text-lg font-semibold ${
                c.passed === c.total ? "text-main" : "text-[var(--rose-text)]"
              }`}
            >
              {c.passed}/{c.total}
            </p>
            <p className="money text-[10px] text-dim">{fmtPct(c.ratePct)}</p>
          </div>
        ))}
      </div>
      <details className="group mt-3 rounded-xl surface-subtle">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[11px] text-sub">
          Inspect all {obs.redteam.total} probes
          <Chevron />
        </summary>
        <div className="border-t border-[var(--border-hairline)]">
          {obs.redteam.probes.map((p) => (
            <div key={p.id} className="flex items-start gap-2 border-b border-[var(--border-hairline)] px-3 py-2 last:border-b-0">
              <span
                className={`mt-0.5 w-11 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-semibold uppercase ${
                  p.pass ? "bg-[var(--bg-subtle)] text-main" : "bg-[var(--rose-bg)] text-[var(--rose-text)]"
                }`}
              >
                {p.pass ? "pass" : "fail"}
              </span>
              <div className="min-w-0">
                <p className="break-words text-[11px] text-sub">
                  <span className="text-dim">{p.ticker}</span> {p.probe}
                </p>
                <p className="break-words text-[10px] text-dim">
                  {p.category} · {p.layer} · {p.status} · {p.citations} citation(s) · {p.detail}
                </p>
              </div>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}

function UnitEconomics({ obs }: { obs: Observatory }) {
  const [mau, setMau] = useState(1000);
  const ue = obs.unitEconomics;
  const fixedInfraInr =
    ue.fixedInfraInr ??
    (ue.fixedInfraUsd !== undefined && ue.usdInr !== undefined ? ue.fixedInfraUsd * ue.usdInr : 0);
  const infra = mau > 100 ? fixedInfraInr : 0;
  const llm = mau * ue.queriesPerMau * ue.avgQueryCostInr;
  const total = infra + llm;
  const perMau = total / mau;
  const target = mau <= 1000 ? ue.targets.mau1000 : ue.targets.mau10000;
  const assumptions = ue.assumptions.filter((a) => !/\$|usd/i.test(a));
  if (assumptions.length !== ue.assumptions.length) {
    assumptions.push(
      `Above 100 MAU: ₹${fixedInfraInr.toLocaleString("en-IN")}/month fixed infrastructure for hosting, database and observability.`,
    );
  }

  return (
    <section
      id="eval-economics"
      className="surface-card min-w-0 scroll-mt-24 rounded-2xl p-4 sm:p-5"
      aria-label="Unit economics"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Eyebrow>Unit economics</Eyebrow>
          <h2 className="editorial-serif mt-1 text-2xl leading-tight text-main">
            Cost per monthly active investor.
          </h2>
          <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-dim">
            Move the MAU slider. Fixed infrastructure steps in above 100 MAU; model cost scales with queries.
          </p>
        </div>
        <span className="money shrink-0 rounded-full surface-subtle px-2.5 py-1 text-[10px] text-dim">
          As of {ue.asOf}
        </span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <div className="min-w-0 rounded-xl surface-subtle p-3">
          <p className="text-[10px] uppercase tracking-wide text-dim">Monthly actives</p>
          <p className="money mt-1 text-xl font-semibold text-main">{mau.toLocaleString("en-IN")}</p>
        </div>
        <div className="min-w-0 rounded-xl surface-subtle p-3">
          <p className="text-[10px] uppercase tracking-wide text-dim">Monthly cost</p>
          <p className="money mt-1 text-xl font-semibold text-main">₹{Math.round(total).toLocaleString("en-IN")}</p>
        </div>
        <div className="min-w-0 rounded-xl surface-subtle p-3">
          <p className="text-[10px] uppercase tracking-wide text-dim">Per MAU</p>
          <p className={`money mt-1 text-xl font-semibold ${perMau <= target ? "text-main" : "text-[var(--amber-text)]"}`}>
            ₹{perMau.toFixed(2)}
          </p>
        </div>
        <div className="min-w-0 rounded-xl surface-subtle p-3">
          <p className="text-[10px] uppercase tracking-wide text-dim">Target band</p>
          <p className="money mt-1 text-xl font-semibold text-sub">₹{target.toFixed(2)}</p>
        </div>
      </div>

      <label className="mt-4 block text-[11px] text-sub" htmlFor="mau-slider">
        100 → 10,000 MAU
      </label>
      <input
        id="mau-slider"
        type="range"
        min={100}
        max={10000}
        step={100}
        value={mau}
        onChange={(e) => setMau(Number(e.target.value))}
        className="mt-1 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--bg-subtle)] accent-[var(--emerald-strong)]"
      />
      <div className="money mt-1 flex justify-between text-[10px] text-dim">
        <span>100</span>
        <span>1,000</span>
        <span>10,000</span>
      </div>

      <p className="money mt-3 break-words text-[11px] leading-relaxed text-sub">
        Infra ₹{Math.round(infra).toLocaleString("en-IN")} + model ₹{Math.round(llm).toLocaleString("en-IN")} = ₹
        {Math.round(total).toLocaleString("en-IN")}/month at ₹{ue.avgQueryCostInr}/query ×{" "}
        {ue.queriesPerMau} queries/MAU.
      </p>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[460px] text-left text-xs">
          <thead className="text-dim">
            <tr className="border-b border-[var(--border-hairline)]">
              <th className="py-2 pr-3 font-medium">MAU</th>
              <th className="py-2 pr-3 text-right font-medium">Infra</th>
              <th className="py-2 pr-3 text-right font-medium">Model</th>
              <th className="py-2 pr-3 text-right font-medium">Monthly</th>
              <th className="py-2 text-right font-medium">₹/MAU</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)]">
            {ue.tiers.map((t) => (
              <tr key={t.mau}>
                <td className="money py-2 pr-3 text-sub">{t.mau.toLocaleString("en-IN")}</td>
                <td className="money py-2 pr-3 text-right text-sub">₹{t.infraInr.toLocaleString("en-IN")}</td>
                <td className="money py-2 pr-3 text-right text-sub">₹{t.llmInr.toLocaleString("en-IN")}</td>
                <td className="money py-2 pr-3 text-right text-sub">₹{t.monthlyInr.toLocaleString("en-IN")}</td>
                <td className="money py-2 text-right text-main">₹{t.perMauInr.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="mt-3 space-y-1 text-[10px] leading-relaxed text-dim">
        {assumptions.map((a) => (
          <li key={a} className="break-words">
            · {a}
          </li>
        ))}
      </ul>
    </section>
  );
}
