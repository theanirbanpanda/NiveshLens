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
          against the live transcript corpus and real model calls
          {data?.dataset
            ? ` (${data.dataset.factual} factual, ${data.dataset.falsePositive ?? 0} false-positive guard checks, ${data.dataset.unanswerable} unanswerable, ${data.dataset.sebi} SEBI traps)`
            : ""}
          . No mocked providers, no LLM judge — quotes are re-verified by string match against Postgres.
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
                The corpus is five NSE transcripts. Absence of an answer means “not in these documents,” not “not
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
