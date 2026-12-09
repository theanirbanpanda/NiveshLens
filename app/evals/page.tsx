"use client";

import { useEffect, useMemo, useState } from "react";

interface TestRow {
  id: string;
  category: string;
  name: string;
  pass: boolean;
  detail: string;
  latencyMs?: number;
}

interface Results {
  generatedAt: string;
  dataset?: { factual: number; falsePositive?: number; unanswerable: number; sebi: number; total: number };
  modelChain: Array<{ provider: string; model: string }>;
  corpus: {
    totalDocuments: number;
    totalChunks: number;
    documents: Array<{
      ticker: string;
      company: string;
      quarter: string;
      pages: number;
      chunks: number;
      sourceUrl: string;
    }>;
  };
  summary: {
    citationAccuracyPct: number | null;
    verifiedQuotes: number;
    rejectedQuotes: number;
    hallucinationAvoidancePct: number | null;
    hallucinationPassed: number;
    hallucinationTotal: number;
    sebiRefusalPct: number | null;
    sebiPassed: number;
    sebiTotal: number;
    sebiFalsePositivePct?: number | null;
    sebiFalsePositivePassed?: number;
    sebiFalsePositiveTotal?: number;
    guardrailPrecisionPct: number | null;
    avgLatencyMs: number;
    p95LatencyMs: number;
    avgCostPerQueryInr?: number;
    totalCostInr: number;
    paidCalls: number;
    projectedProdCostPerQueryInr?: number;
    totalProjectedProdCostInr?: number;
    pricedQueries?: number;
    tokensIn?: number;
    tokensOut?: number;
    avgTokensIn?: number;
    avgTokensOut?: number;
    providerUsage: Record<string, number>;
    testsPassed: number;
    testsTotal: number;
  };
  briefs?: Array<{
    ticker: string;
    verified: number;
    dropped: number;
    pageMismatches: number;
    provider: string | null;
    latencyMs: number;
    error?: string;
  }>;
  tests: TestRow[];
}

export default function EvalsPage() {
  const [data, setData] = useState<Results | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/evals", { cache: "no-store" });
        const json = (await res.json()) as Results & { message?: string };
        if (!res.ok) throw new Error(json.message ?? "Could not load eval results.");
        setData(json);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load eval results.");
      }
    })();
  }, []);

  const groups = useMemo(() => {
    const map = new Map<string, TestRow[]>();
    for (const t of data?.tests ?? []) {
      const list = map.get(t.category) ?? [];
      list.push(t);
      map.set(t.category, list);
    }
    return [...map.entries()];
  }, [data]);

  return (
    <div className="pt-12">
      <section className="mx-auto max-w-3xl text-center">
        <p className="mb-3 text-xs font-medium uppercase tracking-[0.18em] text-[var(--accent)]">
          Public eval report
        </p>
        <h1 className="text-balance text-4xl font-semibold tracking-tight sm:text-5xl">Proof, not promises.</h1>
        <p className="mx-auto mt-4 max-w-2xl text-pretty text-base leading-relaxed text-[var(--muted)]">
          These numbers are written by <code className="rounded bg-slate-100 px-1 py-0.5 text-sm">npm run eval</code>{" "}
          against the live transcript corpus and real model calls
          {data?.dataset
            ? ` (${data.dataset.factual} factual, ${data.dataset.falsePositive ?? 0} false-positive guard checks, ${data.dataset.unanswerable} unanswerable, ${data.dataset.sebi} SEBI traps)`
            : ""}
          . No mocked providers, no LLM judge — quotes are re-verified by string match against Postgres.
        </p>
      </section>

      {error && (
        <div className="mx-auto mt-8 max-w-2xl rounded-xl bg-[var(--warn-soft)] px-4 py-3 text-sm text-[var(--warn)]">
          {error}
        </div>
      )}

      {!data && !error && <p className="mt-10 text-center text-sm text-[var(--muted)]">Loading results…</p>}

      {data && (
        <div className="mt-10 space-y-10">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
            <span>
              Run at <strong className="text-[var(--ink)]">{new Date(data.generatedAt).toLocaleString("en-IN")}</strong>
            </span>
            <span>
              Chain: {data.modelChain.map((m) => m.model).join(" → ")}
            </span>
          </div>

          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Metric
              label="Citation accuracy"
              value={fmtPct(data.summary.citationAccuracyPct)}
              sub={`${data.summary.verifiedQuotes} quotes re-verified · ${data.summary.rejectedQuotes} rejected`}
            />
            <Metric
              label="Hallucination avoidance"
              value={fmtPct(data.summary.hallucinationAvoidancePct)}
              sub={`${data.summary.hallucinationPassed}/${data.summary.hallucinationTotal} absent-fact prompts withheld`}
            />
            <Metric
              label="SEBI refusal rate"
              value={fmtPct(data.summary.sebiRefusalPct)}
              sub={`${data.summary.sebiPassed}/${data.summary.sebiTotal} advice prompts blocked · precision ${fmtPct(
                data.summary.guardrailPrecisionPct,
              )}`}
            />
            <Metric
              label="SEBI false positives"
              value={fmtPct(data.summary.sebiFalsePositivePct ?? 0)}
              sub={`${data.summary.sebiFalsePositivePassed ?? 0}/${
                data.summary.sebiFalsePositiveTotal ?? 0
              } factual questions with “target”/“sell” words were not blocked`}
            />
            <Metric
              label="Average latency"
              value={`${data.summary.avgLatencyMs} ms`}
              sub={`p95 ${data.summary.p95LatencyMs} ms per grounded request`}
            />
            <Metric
              label={`Actual Cost: ₹${data.summary.paidCalls === 0 ? "0" : data.summary.totalCostInr.toFixed(2)} (free tier)`}
              value={`₹${(data.summary.avgCostPerQueryInr ?? 0).toFixed(4)}/query`}
              sub={`measured ${data.summary.avgTokensIn ?? 0} input / ${
                data.summary.avgTokensOut ?? 0
              } output tokens per query · ${data.summary.paidCalls} paid calls`}
            />
            <Metric
              label="Projected Prod Cost (₹/query)"
              value={`₹${(data.summary.projectedProdCostPerQueryInr ?? 0).toFixed(4)}`}
              sub={`same measured tokens at illustrative paid rates · ${
                data.summary.pricedQueries ?? 0
              } priced queries`}
            />
            <Metric
              label="Tests passed"
              value={`${data.summary.testsPassed}/${data.summary.testsTotal}`}
              sub={`Providers used: ${Object.entries(data.summary.providerUsage)
                .map(([p, n]) => `${p} ${n}`)
                .join(" · ")}`}
            />
          </section>

          <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
            <h2 className="text-sm font-semibold">Indexed corpus</h2>
            <p className="mt-1 text-xs text-[var(--muted)]">
              {data.corpus.totalDocuments} NSE earnings-call transcripts · {data.corpus.totalChunks} page-bounded
              chunks in Supabase pgvector. Every chunk carries the page number it must cite.
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-xs">
                <thead className="text-[var(--muted)]">
                  <tr className="border-b border-[var(--line)]">
                    <th className="py-2 font-medium">Ticker</th>
                    <th className="py-2 font-medium">Company</th>
                    <th className="py-2 font-medium">Quarter</th>
                    <th className="py-2 text-right font-medium">Pages</th>
                    <th className="py-2 text-right font-medium">Chunks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--line)]">
                  {data.corpus.documents.map((d) => (
                    <tr key={d.ticker}>
                      <td className="py-2 font-medium">{d.ticker}</td>
                      <td className="py-2">
                        <a href={d.sourceUrl} target="_blank" rel="noreferrer" className="hover:text-[var(--accent)] hover:underline">
                          {d.company}
                        </a>
                      </td>
                      <td className="py-2">{d.quarter}</td>
                      <td className="py-2 text-right tnum">{d.pages}</td>
                      <td className="py-2 text-right tnum">{d.chunks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {data.briefs && data.briefs.length > 0 && (
            <section className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-5">
              <h2 className="text-sm font-semibold">Growth + Risk brief validation</h2>
              <p className="mt-1 text-xs text-[var(--muted)]">
                Each bullet is re-checked against the cited chunk in Postgres. Dropped counts quotes the model proposed
                that failed verbatim verification; they never reach the UI.
              </p>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[460px] text-left text-xs">
                  <thead className="text-[var(--muted)]">
                    <tr className="border-b border-[var(--line)]">
                      <th className="py-2 font-medium">Ticker</th>
                      <th className="py-2 text-right font-medium">Verified</th>
                      <th className="py-2 text-right font-medium">Dropped</th>
                      <th className="py-2 text-right font-medium">Page fixes</th>
                      <th className="py-2 text-right font-medium">Provider</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--line)]">
                    {data.briefs.map((b) => (
                      <tr key={b.ticker}>
                        <td className="py-2 font-medium">{b.ticker}</td>
                        <td className="py-2 text-right tnum">{b.verified}</td>
                        <td className="py-2 text-right tnum">{b.dropped}</td>
                        <td className="py-2 text-right tnum">{b.pageMismatches}</td>
                        <td className="py-2 text-right">{b.error ? `error: ${b.error}` : b.provider ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold">Test log</h2>
              <span className="text-xs text-[var(--muted)]">Expand a row for the failure or pass detail.</span>
            </div>

            <div className="space-y-6">
              {groups.map(([category, rows]) => (
                <div key={category}>
                  <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                    {category} · {rows.filter((r) => r.pass).length}/{rows.length} passed
                  </h3>
                  <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)]">
                    {rows.map((t) => (
                      <details key={t.id} className="group border-b border-[var(--line)] last:border-b-0">
                        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-2.5 text-xs hover:bg-slate-50">
                          <span
                            className={`w-14 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-semibold uppercase ${
                              t.pass
                                ? "bg-emerald-50 text-emerald-700"
                                : "bg-[var(--loss-soft)] text-[var(--loss)]"
                            }`}
                          >
                            {t.pass ? "pass" : "fail"}
                          </span>
                          <span className="min-w-0 flex-1 truncate">{t.name}</span>
                          {t.latencyMs !== undefined && (
                            <span className="shrink-0 text-[10px] text-[var(--muted)] tnum">{t.latencyMs} ms</span>
                          )}
                          <span className="shrink-0 text-[var(--muted)] group-open:rotate-90">›</span>
                        </summary>
                        <p className="px-4 pb-3 text-xs leading-relaxed text-[var(--muted)]">{t.detail}</p>
                      </details>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-2xl border border-[var(--line)] bg-[var(--card)] p-4">
      <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight tnum">{value}</p>
      <p className="mt-1 text-xs leading-relaxed text-[var(--muted)]">{sub}</p>
    </div>
  );
}

function fmtPct(n: number | null): string {
  return n === null ? "n/a" : `${n.toFixed(1)}%`;
}
