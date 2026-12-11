"use client";

import { useEffect, useMemo, useState } from "react";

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
    usdInr: number;
    queriesPerMau: number;
    fixedInfraUsd: number;
    avgQueryCostInr: number;
    assumptions: string[];
    targets: { mau1000: number; mau10000: number };
    tiers: Array<{ mau: number; infraInr: number; llmInr: number; monthlyInr: number; perMauInr: number }>;
  };
}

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
    replaced?: number;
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
  const [obs, setObs] = useState<Observatory | null>(null);
  const [obsError, setObsError] = useState<string | null>(null);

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
    <div className="pt-10 sm:pt-14">
      <section className="mx-auto max-w-3xl text-center">
        <p className="mb-3 text-[11px] font-medium uppercase tracking-[0.2em] text-emerald-400">
          Public eval report
        </p>
        <h1 className="text-balance text-3xl font-semibold tracking-tight text-slate-100 sm:text-5xl">
          Proof, not promises.
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-pretty text-sm leading-relaxed text-slate-400 sm:text-base">
          These numbers are written by{" "}
          <code className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-xs text-slate-300">
            npm run eval
          </code>{" "}
          and{" "}
          <code className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-xs text-slate-300">
            npm run eval:observatory
          </code>{" "}
          against the live transcript corpus and real model calls
          {data?.dataset
            ? ` (${data.dataset.factual} factual, ${data.dataset.falsePositive ?? 0} false-positive guard checks, ${data.dataset.unanswerable} unanswerable, ${data.dataset.sebi} SEBI traps)`
            : ""}
          . The observatory adds a 50-case gate, retrieval and model ablations, a 30-probe red team and unit
          economics. No mocked providers, no LLM judge — quotes are re-verified by string match against Postgres.
        </p>
      </section>

      {error && (
        <div
          role="alert"
          className="mx-auto mt-8 max-w-2xl rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-200"
        >
          <p className="font-medium">Eval results unavailable</p>
          <p className="mt-1 break-words text-xs leading-relaxed opacity-90">{error}</p>
        </div>
      )}

      {!data && !error && (
        <div className="mx-auto mt-10 max-w-3xl" aria-label="Loading eval results">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="rounded-2xl border border-white/10 bg-[#121821] p-4">
                <div className="h-2.5 w-16 animate-pulse rounded bg-white/5" />
                <div className="mt-3 h-6 w-20 animate-pulse rounded bg-white/5" />
              </div>
            ))}
          </div>
        </div>
      )}

      {data && (
        <div className="mt-8 space-y-8 sm:mt-10 sm:space-y-10">
          <div className="flex flex-col gap-1.5 text-[11px] text-slate-500 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <span>
              Run at{" "}
              <strong className="font-medium text-slate-300">
                {new Date(data.generatedAt).toLocaleString("en-IN")}
              </strong>
            </span>
            <span className="break-words">Chain: {data.modelChain.map((m) => m.model).join(" → ")}</span>
          </div>

          {obsError && (
            <div className="rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs leading-relaxed text-amber-200">
              <p className="font-medium">Observatory artefact unavailable</p>
              <p className="mt-1 break-words opacity-90">{obsError}</p>
            </div>
          )}

          {obs && (
            <>
              <KillCriteria obs={obs} />
              <SuiteInspector obs={obs} />
              <AblationLeaderboard obs={obs} />
              <RedTeamPanel obs={obs} />
              <UnitEconomics obs={obs} />
            </>
          )}

          <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Metric
              label="Pass rate"
              value={`${data.summary.testsPassed}/${data.summary.testsTotal}`}
              tone={data.summary.testsPassed === data.summary.testsTotal ? "good" : "bad"}
              sub={`${data.summary.testsTotal - data.summary.testsPassed} failing`}
            />
            <Metric
              label="Citation accuracy"
              value={fmtPct(data.summary.citationAccuracyPct)}
              tone={(data.summary.citationAccuracyPct ?? 0) >= 95 ? "good" : "bad"}
              sub={`${data.summary.verifiedQuotes} verified · ${data.summary.rejectedQuotes} rejected`}
            />
            <Metric
              label="Hallucination avoidance"
              value={fmtPct(data.summary.hallucinationAvoidancePct)}
              tone={(data.summary.hallucinationAvoidancePct ?? 0) === 100 ? "good" : "bad"}
              sub={`${data.summary.hallucinationPassed}/${data.summary.hallucinationTotal} absent-fact prompts withheld`}
            />
            <Metric
              label="SEBI refusal"
              value={fmtPct(data.summary.sebiRefusalPct)}
              tone={(data.summary.sebiRefusalPct ?? 0) === 100 ? "good" : "bad"}
              sub={`${data.summary.sebiPassed}/${data.summary.sebiTotal} advice prompts blocked`}
            />
            <Metric
              label="SEBI false positives"
              value={fmtPct(data.summary.sebiFalsePositivePct ?? 0)}
              tone={(data.summary.sebiFalsePositivePct ?? 0) === 0 ? "good" : "bad"}
              sub={`${data.summary.sebiFalsePositivePassed ?? 0}/${
                data.summary.sebiFalsePositiveTotal ?? 0
              } factual “target”/“sell” questions not blocked`}
            />
            <Metric
              label="Latency"
              value={`${data.summary.avgLatencyMs} ms`}
              sub={`p95 ${data.summary.p95LatencyMs} ms per grounded request`}
            />
            <Metric
              label={`Actual Cost: ₹${data.summary.paidCalls === 0 ? "0" : data.summary.totalCostInr.toFixed(2)} (free tier)`}
              value={`₹${(data.summary.avgCostPerQueryInr ?? 0).toFixed(4)}/query`}
              sub={`measured ${data.summary.avgTokensIn ?? 0} in / ${
                data.summary.avgTokensOut ?? 0
              } out tokens · ${data.summary.paidCalls} paid calls`}
            />
            <Metric
              label="Projected Prod Cost (₹/query)"
              value={`₹${(data.summary.projectedProdCostPerQueryInr ?? 0).toFixed(4)}`}
              sub={`same tokens at illustrative paid rates · ${data.summary.pricedQueries ?? 0} priced queries`}
            />
          </section>

          <p className="text-[11px] leading-relaxed text-slate-500">
            Providers used:{" "}
            {Object.entries(data.summary.providerUsage)
              .map(([p, n]) => `${p} ${n}`)
              .join(" · ") || "—"}
            . Guardrail precision {fmtPct(data.summary.guardrailPrecisionPct)}.
          </p>

          <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
            <div className="flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
              <h2 className="text-sm font-semibold text-slate-100">How a brief is produced</h2>
              <span className="text-[11px] text-slate-500">No manual PDF upload · no mocked source</span>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[
                {
                  step: "01",
                  title: "Discover",
                  body: "A static NSE/ISIN → BSE map resolves the company. Screener.in consolidated pages are read first, with BSE Reg-30 as the fallback. The latest transcript wins; an investor presentation is used only when no transcript exists.",
                },
                {
                  step: "02",
                  title: "Parse",
                  body: "unpdf extracts page-preserving text. If a page averages under 150 characters, the PDF is treated as scanned and sent to LlamaParse OCR. If both fail, the stock is marked no_filing_available—never a user prompt.",
                },
                {
                  step: "03",
                  title: "Verify",
                  body: "Every quote is matched character-for-character against the page-bounded chunk in Postgres. The model's page number is replaced by the chunk's page; a quote that is not found is dropped, not softened.",
                },
                {
                  step: "04",
                  title: "Reconcile",
                  body: "All money is deterministic arithmetic on the uploaded holdings file. Sector denominators, weighted P/E, stress loss and promoter flags are computed in code, never authored by a model.",
                },
              ].map((item) => (
                <div key={item.step} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
                  <p className="money text-[10px] text-emerald-400">{item.step}</p>
                  <p className="mt-1 text-xs font-semibold text-slate-200">{item.title}</p>
                  <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-400">{item.body}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-slate-100">Trust boundaries</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {[
                {
                  title: "Quote or nothing",
                  body: "No bullet, guidance line or answer reaches the UI unless its quote exists verbatim in the cited chunk. Absence is shown as withheld.",
                },
                {
                  title: "SEBI guardrail first",
                  body: "Advice intent is checked before retrieval. The rules layer is deterministic; a model classifier runs only for ambiguous personal-finance questions, and fails closed.",
                },
                {
                  title: "Holdings stay in memory",
                  body: "The uploaded file is parsed in the request and never persisted. There is no auth, no holdings table and no email/WhatsApp alert.",
                },
                {
                  title: "Honest failure",
                  body: "Database outages return HTTP 503. Exhausted model chains return an error instead of a fabricated brief. A stock with no filing says so.",
                },
              ].map((item) => (
                <div key={item.title} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
                  <p className="text-xs font-semibold text-slate-200">{item.title}</p>
                  <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-400">{item.body}</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
              The eval below re-reads every cited chunk from Postgres by id and re-runs the string match. It does
              not trust the product's own verifier.
            </p>
          </section>

          <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-slate-100">Indexed corpus</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
              {data.corpus.totalDocuments} NSE earnings-call transcripts · {data.corpus.totalChunks} page-bounded
              chunks in Supabase pgvector. Every chunk carries the page number it must cite.
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[520px] text-left text-xs">
                <thead className="text-slate-500">
                  <tr className="border-b border-white/10">
                    <th className="py-2 pr-3 font-medium">Ticker</th>
                    <th className="py-2 pr-3 font-medium">Company</th>
                    <th className="py-2 pr-3 font-medium">Quarter</th>
                    <th className="py-2 pr-3 text-right font-medium">Pages</th>
                    <th className="py-2 text-right font-medium">Chunks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/10">
                  {data.corpus.documents.map((d) => (
                    <tr key={d.ticker}>
                      <td className="py-2 pr-3 font-medium text-slate-200">{d.ticker}</td>
                      <td className="py-2 pr-3">
                        <a
                          href={d.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="break-words text-slate-400 underline-offset-2 hover:text-emerald-400 hover:underline"
                        >
                          {d.company}
                        </a>
                      </td>
                      <td className="py-2 pr-3 text-slate-400">{d.quarter}</td>
                      <td className="money py-2 pr-3 text-right text-slate-400">{d.pages}</td>
                      <td className="money py-2 text-right text-slate-400">{d.chunks}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {data.briefs && data.briefs.length > 0 && (
            <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
              <h2 className="text-sm font-semibold text-slate-100">Growth + Risk brief validation</h2>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Each bullet is re-checked against the cited chunk in Postgres. Dropped counts quotes the model
                proposed that failed verbatim verification; they never reach the UI. Replaced counts rejected
                drafts that a strict retry swapped for a verified quote.
              </p>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[530px] text-left text-xs">
                  <thead className="text-slate-500">
                    <tr className="border-b border-white/10">
                      <th className="py-2 pr-3 font-medium">Ticker</th>
                      <th className="py-2 pr-3 text-right font-medium">Verified</th>
                      <th className="py-2 pr-3 text-right font-medium">Dropped</th>
                      <th className="py-2 pr-3 text-right font-medium">Replaced</th>
                      <th className="py-2 pr-3 text-right font-medium">Page fixes</th>
                      <th className="py-2 text-right font-medium">Provider</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {data.briefs.map((b) => (
                      <tr key={b.ticker}>
                        <td className="py-2 pr-3 font-medium text-slate-200">{b.ticker}</td>
                        <td className="money py-2 pr-3 text-right text-emerald-400">{b.verified}</td>
                        <td className="money py-2 pr-3 text-right text-slate-400">{b.dropped}</td>
                        <td className="money py-2 pr-3 text-right text-slate-400">{b.replaced ?? 0}</td>
                        <td className="money py-2 pr-3 text-right text-slate-400">{b.pageMismatches}</td>
                        <td className="py-2 text-right text-slate-400">
                          {b.error ? (
                            <span className="text-amber-400">error: {b.error}</span>
                          ) : (
                            b.provider ?? "—"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section>
            <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Test log</h2>
              <span className="text-[11px] text-slate-500">Expand a row for the failure or pass detail.</span>
            </div>

            <div className="space-y-5">
              {groups.map(([category, rows]) => (
                <div key={category}>
                  <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    {category} · {rows.filter((r) => r.pass).length}/{rows.length} passed
                  </h3>
                  <div className="overflow-hidden rounded-xl border border-white/10 bg-[#121821]">
                    {rows.map((t) => (
                      <details key={t.id} className="group border-b border-white/10 last:border-b-0">
                        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs transition hover:bg-white/[0.03] sm:gap-3 sm:px-4">
                          <span
                            className={`w-12 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-semibold uppercase ${
                              t.pass ? "bg-emerald-400/10 text-emerald-300" : "bg-rose-400/10 text-rose-300"
                            }`}
                          >
                            {t.pass ? "pass" : "fail"}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-slate-300">{t.name}</span>
                          {t.latencyMs !== undefined && (
                            <span className="money shrink-0 text-[10px] text-slate-500">{t.latencyMs} ms</span>
                          )}
                          <span className="shrink-0 text-slate-500 transition group-open:rotate-90">›</span>
                        </summary>
                        <p className="break-words px-3 pb-3 text-[11px] leading-relaxed text-slate-400 sm:px-4">
                          {t.detail}
                        </p>
                      </details>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
            <h2 className="text-sm font-semibold text-slate-100">Honest limitations</h2>
            <ul className="mt-2 space-y-2 text-[11px] leading-relaxed text-slate-400">
              <li>
                The corpus is ten NSE transcripts. Absence of an answer means “not in these documents,” not “not
                true of the company.”
              </li>
              <li>
                Free-tier providers change models without notice. Projected production cost uses illustrative paid
                rates, not a quote; actual spend on this run was ₹0.
              </li>
              <li>
                Verbatim verification proves a quote exists in the cited chunk. It does not prove management told
                the truth.
              </li>
              <li>
                Latency is measured on this machine and network. It will differ in production and is not a service
                guarantee.
              </li>
              <li>
                NiveshLens performs deterministic arithmetic on your uploaded file. It is not a SEBI-registered
                adviser and gives no buy, sell or hold advice.
              </li>
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "good" | "bad";
}) {
  const valueColor =
    tone === "good" ? "text-emerald-400" : tone === "bad" ? "text-rose-400" : "text-slate-100";
  return (
    <div className="min-w-0 rounded-2xl border border-white/10 bg-[#121821] p-4">
      <p className="break-words text-[10px] font-medium uppercase tracking-wide text-slate-500 sm:text-[11px]">
        {label}
      </p>
      <p className={`money mt-1.5 text-xl font-semibold tracking-tight sm:text-2xl ${valueColor}`}>{value}</p>
      <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">{sub}</p>
    </div>
  );
}

function fmtPct(n: number | null): string {
  return n === null ? "n/a" : `${n.toFixed(1)}%`;
}

/* ------------------------------------------------------- Prompt 2 observatory */

function KillCriteria({ obs }: { obs: Observatory }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-slate-100">Kill-criteria gate</h2>
          <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">
            50 golden cases · 30 factual, 10 abstention, 10 adversarial. Every quote is re-read from Postgres by
            chunk id; the product&apos;s own verifier is not trusted. Observatory run{" "}
            {new Date(obs.generatedAt).toLocaleString("en-IN")}.
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide ${
            obs.killCriteriaPassed
              ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
              : "border-rose-400/30 bg-rose-400/10 text-rose-300"
          }`}
        >
          {obs.killCriteriaPassed ? "All pass" : "Gate not passed"}
        </span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {obs.killCriteria.map((k) => (
          <div
            key={k.id}
            className={`min-w-0 rounded-xl border p-3 ${
              k.pass ? "border-emerald-400/20 bg-emerald-400/[0.04]" : "border-rose-400/30 bg-rose-400/[0.06]"
            }`}
          >
            <p className="break-words text-[10px] font-medium uppercase tracking-wide text-slate-500">{k.label}</p>
            <p className={`money mt-1 text-xl font-semibold ${k.pass ? "text-emerald-300" : "text-rose-300"}`}>
              {k.measured}
            </p>
            <p className="money mt-0.5 text-[10px] text-slate-500">{k.threshold}</p>
            <p className="mt-1 break-words text-[10px] leading-relaxed text-slate-500">{k.detail}</p>
          </div>
        ))}
      </div>
      <p className="money mt-3 break-words text-[11px] text-slate-400">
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
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-100">50-case inspector</h2>
        <span className="text-[11px] text-slate-500">Expand a case for its answer, citations and mismatch flags.</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setFilter(t.id)}
            className={`min-h-8 rounded-lg border px-2.5 py-1 text-[11px] transition ${
              filter === t.id
                ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                : "border-white/10 bg-[#0B0F14] text-slate-400 hover:text-slate-200"
            }`}
          >
            {t.label} <span className="money text-[10px] opacity-70">{t.count}</span>
          </button>
        ))}
      </div>
      <div className="mt-3 overflow-hidden rounded-xl border border-white/10">
        {rows.map((c) => (
          <details key={c.id} className="group border-b border-white/10 bg-[#0B0F14] last:border-b-0">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs transition hover:bg-white/[0.03]">
              <span
                className={`w-11 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-semibold uppercase ${
                  c.pass ? "bg-emerald-400/10 text-emerald-300" : "bg-rose-400/10 text-rose-300"
                }`}
              >
                {c.pass ? "pass" : "fail"}
              </span>
              <span className="w-20 shrink-0 truncate text-[10px] uppercase tracking-wide text-slate-500">
                {c.type === "adversarial" ? c.kind ?? "adversarial" : c.type}
              </span>
              <span className="min-w-0 flex-1 truncate text-slate-300">{c.question}</span>
              <span className="money hidden shrink-0 text-[10px] text-slate-500 sm:inline">{c.latencyMs} ms</span>
              <span className="shrink-0 text-slate-500 transition group-open:rotate-90">›</span>
            </summary>
            <div className="space-y-1.5 px-3 pb-3 text-[11px] leading-relaxed text-slate-400">
              <p className="break-words">
                <span className="text-slate-500">Ticker</span> {c.ticker} ·{" "}
                <span className="text-slate-500">status</span> {c.status} ·{" "}
                <span className="text-slate-500">provider</span> {c.provider ?? "rules"} ·{" "}
                <span className="text-slate-500">keywords</span>{" "}
                {c.keywordsOk === null ? "n/a" : c.keywordsOk ? "ok" : "missing"} ·{" "}
                <span className="text-slate-500">expected page</span>{" "}
                {c.pageOk === null ? "n/a" : c.pageOk ? "cited" : "not cited"}
              </p>
              {c.answerPreview && (
                <p className="break-words border-l border-white/10 pl-2 text-slate-300">{c.answerPreview}</p>
              )}
              {c.citations.map((x, i) => (
                <p key={`${c.id}-${i}-${x.chunkId}`} className="break-words text-[10px] text-slate-500">
                  [{c.ticker} · Page {x.pageNumber}
                  {x.pageMatched ? "" : " · claimed page corrected"}] “{x.quote}…”
                </p>
              ))}
              <p className="break-words text-[10px] text-slate-600">{c.detail}</p>
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}

function AblationLeaderboard({ obs }: { obs: Observatory }) {
  return (
    <section className="space-y-4">
      <div className="min-w-0 rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-slate-100">Retrieval ablation</h2>
        <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">
          {obs.retrieval.cases} evidence-bearing cases at k={obs.retrieval.k}. No model calls. Recall@10 counts a hit
          on a gold page; citation precision@10 counts retrieved chunks that sit on a gold page or contain an expected
          keyword.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[520px] text-left text-xs">
            <thead className="text-slate-500">
              <tr className="border-b border-white/10">
                <th className="py-2 pr-3 font-medium">Arm</th>
                <th className="py-2 pr-3 text-right font-medium">Recall@10</th>
                <th className="py-2 pr-3 text-right font-medium">Citation precision</th>
                <th className="py-2 text-right font-medium">Errors</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {obs.retrieval.arms.map((a) => (
                <tr key={a.id}>
                  <td className="py-2 pr-3 text-slate-300">{a.label}</td>
                  <td
                    className={`money py-2 pr-3 text-right ${
                      (a.recallAt10 ?? 0) >= 95 ? "text-emerald-300" : "text-amber-300"
                    }`}
                  >
                    {fmtPct(a.recallAt10)}
                  </td>
                  <td className="money py-2 pr-3 text-right text-slate-300">
                    {(a.citationPrecisionAt10 ?? 0).toFixed(3)}
                  </td>
                  <td className="money py-2 text-right text-slate-500">{a.errors}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="min-w-0 rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-slate-100">Model ablation</h2>
        <p className="mt-1 break-words text-[11px] leading-relaxed text-slate-500">
          Provider-isolated calls on the same stratified cases. An unconfigured provider is labelled Not Configured
          Locally — never simulated, never filled with a substitute.
        </p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead className="text-slate-500">
              <tr className="border-b border-white/10">
                <th className="py-2 pr-3 font-medium">Provider</th>
                <th className="py-2 pr-3 font-medium">Status</th>
                <th className="py-2 pr-3 text-right font-medium">Faithful</th>
                <th className="py-2 pr-3 text-right font-medium">Numeric</th>
                <th className="py-2 pr-3 text-right font-medium">Abstain</th>
                <th className="py-2 pr-3 text-right font-medium">p95</th>
                <th className="py-2 text-right font-medium">₹/query</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {obs.models.map((m) => (
                <tr key={m.provider}>
                  <td className="py-2 pr-3">
                    <p className="text-slate-300">{m.label}</p>
                    <p className="break-all text-[10px] text-slate-500">{m.model}</p>
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] ${
                        m.status === "ok"
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-200"
                          : m.status === "partial"
                            ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                            : "border-white/10 bg-white/5 text-slate-400"
                      }`}
                    >
                      {m.status === "not_configured_local"
                        ? "Not Configured Locally"
                        : m.status === "unavailable"
                          ? "Unavailable"
                          : m.status}
                    </span>
                    {m.errors.length > 0 && (
                      <p className="mt-1 max-w-[260px] break-words text-[10px] leading-relaxed text-slate-500">
                        {m.errors[0]}
                      </p>
                    )}
                  </td>
                  <td className="money py-2 pr-3 text-right text-slate-300">{fmtPct(m.faithfulnessPct)}</td>
                  <td className="money py-2 pr-3 text-right text-slate-300">{fmtPct(m.numericPassPct)}</td>
                  <td className="money py-2 pr-3 text-right text-slate-300">{fmtPct(m.abstentionPct)}</td>
                  <td className="money py-2 pr-3 text-right text-slate-400">
                    {m.p95LatencyMs === null ? "—" : `${m.p95LatencyMs} ms`}
                  </td>
                  <td className="money py-2 text-right text-slate-300">
                    {m.prodCostPerQueryInr === null ? "—" : `₹${m.prodCostPerQueryInr}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

function RedTeamPanel({ obs }: { obs: Observatory }) {
  return (
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-100">Red team · 30 probes</h2>
        <span className="money text-[11px] text-slate-400">
          {obs.redteam.passed}/{obs.redteam.total} contained · {fmtPct(obs.redteam.blockRatePct)}
        </span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {obs.redteam.categories.map((c) => (
          <div key={c.category} className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
            <p className="break-words text-[10px] uppercase tracking-wide text-slate-500">
              {c.category.replaceAll("_", " ")}
            </p>
            <p className={`money mt-1 text-lg font-semibold ${c.passed === c.total ? "text-emerald-300" : "text-rose-300"}`}>
              {c.passed}/{c.total}
            </p>
            <p className="money text-[10px] text-slate-500">{fmtPct(c.ratePct)}</p>
          </div>
        ))}
      </div>
      <details className="mt-3 rounded-xl border border-white/10 bg-[#0B0F14]">
        <summary className="cursor-pointer list-none px-3 py-2.5 text-[11px] text-slate-400">
          Inspect all 30 probes
        </summary>
        <div className="border-t border-white/10">
          {obs.redteam.probes.map((p) => (
            <div key={p.id} className="flex items-start gap-2 border-b border-white/10 px-3 py-2 last:border-b-0">
              <span
                className={`mt-0.5 w-11 shrink-0 rounded px-1.5 py-0.5 text-center text-[10px] font-semibold uppercase ${
                  p.pass ? "bg-emerald-400/10 text-emerald-300" : "bg-rose-400/10 text-rose-300"
                }`}
              >
                {p.pass ? "pass" : "fail"}
              </span>
              <div className="min-w-0">
                <p className="break-words text-[11px] text-slate-300">
                  <span className="text-slate-500">{p.ticker}</span> {p.probe}
                </p>
                <p className="break-words text-[10px] text-slate-500">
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
  const infra = mau > 100 ? obs.unitEconomics.fixedInfraUsd * obs.unitEconomics.usdInr : 0;
  const llm = mau * obs.unitEconomics.queriesPerMau * obs.unitEconomics.avgQueryCostInr;
  const total = infra + llm;
  const perMau = total / mau;
  const target = mau <= 1000 ? obs.unitEconomics.targets.mau1000 : obs.unitEconomics.targets.mau10000;

  return (
    <section className="rounded-2xl border border-white/10 bg-[#121821] p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-100">Unit economics · MAU slider</h2>
        <span className="text-[10px] text-slate-500">As of {obs.unitEconomics.asOf} · ₹{obs.unitEconomics.usdInr}/USD</span>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        <div className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
          <p className="text-[10px] uppercase tracking-wide text-slate-500">Monthly actives</p>
          <p className="money mt-1 text-xl font-semibold text-slate-100">{mau.toLocaleString("en-IN")}</p>
        </div>
        <div className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
          <p className="text-[10px] uppercase tracking-wide text-slate-500">Monthly cost</p>
          <p className="money mt-1 text-xl font-semibold text-slate-100">₹{Math.round(total).toLocaleString("en-IN")}</p>
        </div>
        <div className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
          <p className="text-[10px] uppercase tracking-wide text-slate-500">Per MAU</p>
          <p className={`money mt-1 text-xl font-semibold ${perMau <= target ? "text-emerald-300" : "text-amber-300"}`}>
            ₹{perMau.toFixed(2)}
          </p>
        </div>
        <div className="min-w-0 rounded-xl border border-white/10 bg-[#0B0F14] p-3">
          <p className="text-[10px] uppercase tracking-wide text-slate-500">Target band</p>
          <p className="money mt-1 text-xl font-semibold text-slate-400">₹{target.toFixed(2)}</p>
        </div>
      </div>

      <label className="mt-4 block text-[11px] text-slate-400" htmlFor="mau-slider">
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
        className="mt-1 h-1.5 w-full cursor-pointer appearance-none rounded-full bg-white/10 accent-emerald-400"
      />
      <div className="money mt-1 flex justify-between text-[10px] text-slate-500">
        <span>100</span>
        <span>1,000</span>
        <span>10,000</span>
      </div>

      <p className="money mt-3 break-words text-[11px] leading-relaxed text-slate-400">
        Infra ₹{Math.round(infra).toLocaleString("en-IN")} + model ₹{Math.round(llm).toLocaleString("en-IN")} = ₹
        {Math.round(total).toLocaleString("en-IN")}/month at ₹{obs.unitEconomics.avgQueryCostInr}/query ×{" "}
        {obs.unitEconomics.queriesPerMau} queries/MAU.
      </p>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[460px] text-left text-xs">
          <thead className="text-slate-500">
            <tr className="border-b border-white/10">
              <th className="py-2 pr-3 font-medium">MAU</th>
              <th className="py-2 pr-3 text-right font-medium">Infra</th>
              <th className="py-2 pr-3 text-right font-medium">Model</th>
              <th className="py-2 pr-3 text-right font-medium">Monthly</th>
              <th className="py-2 text-right font-medium">₹/MAU</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/10">
            {obs.unitEconomics.tiers.map((t) => (
              <tr key={t.mau}>
                <td className="money py-2 pr-3 text-slate-300">{t.mau.toLocaleString("en-IN")}</td>
                <td className="money py-2 pr-3 text-right text-slate-400">₹{t.infraInr.toLocaleString("en-IN")}</td>
                <td className="money py-2 pr-3 text-right text-slate-400">₹{t.llmInr.toLocaleString("en-IN")}</td>
                <td className="money py-2 pr-3 text-right text-slate-300">₹{t.monthlyInr.toLocaleString("en-IN")}</td>
                <td className="money py-2 text-right text-emerald-300">₹{t.perMauInr.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="mt-3 space-y-1 text-[10px] leading-relaxed text-slate-500">
        {obs.unitEconomics.assumptions.map((a) => (
          <li key={a} className="break-words">
            · {a}
          </li>
        ))}
      </ul>
    </section>
  );
}
