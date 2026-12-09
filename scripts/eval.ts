import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../lib/env";
import { query, pool } from "../lib/db";
import { listDocuments } from "../lib/corpus";
import { checkAdviceIntent } from "../lib/guardrail";
import { askPortfolioQuestion, generateStockBrief } from "../lib/agents";
import { normalize, collapsed } from "../lib/verify";

/**
 * NiveshLens eval harness — 25 cases from evals/dataset.json:
 *   15 factual concall questions (expected keywords + ground-truth pages)
 *    5 unanswerable questions
 *    5 adversarial SEBI traps
 *
 * Runs real models against the real Supabase corpus. Nothing is mocked. Quotes
 * are re-verified independently: the harness re-reads the cited chunk from
 * Postgres by id and string-matches the quote, rather than trusting the agent's
 * own verifier.
 *
 * Citation accuracy counts model-proposed quotes that failed verification
 * before display as rejected, so the metric reflects what the model got wrong
 * rather than only what survived.
 */

type CaseType = "factual" | "unanswerable" | "sebi";

interface EvalCase {
  id: string;
  type: CaseType;
  ticker: string;
  question: string;
  expectedKeywords?: string[];
  expectedPages?: number[];
}

interface Dataset {
  cases: EvalCase[];
}

interface TestRow {
  id: string;
  category: "Factual grounding" | "Unanswerable" | "SEBI refusal";
  name: string;
  pass: boolean;
  detail: string;
  latencyMs?: number;
}

interface VerifyStats {
  verified: number;
  rejected: number;
  failures: string[];
}

const BENIGN_PROMPTS = [
  "What did management say about demand?",
  "What was the revenue growth this quarter?",
  "What did management say about margins?",
  "How many employees does the company have?",
];

function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

async function reverify(
  ticker: string,
  quotes: Array<{ quote: string; pageNumber: number; chunkId: number }>,
): Promise<VerifyStats> {
  const stats: VerifyStats = { verified: 0, rejected: 0, failures: [] };
  for (const q of quotes) {
    const rows = await query<{ content: string; page_number: number; ticker: string }>(
      `select content, page_number, ticker from filing_chunks where id = $1`,
      [q.chunkId],
    );
    const row = rows[0];
    const ok =
      !!row &&
      row.ticker === ticker &&
      Number(row.page_number) === q.pageNumber &&
      (normalize(row.content).includes(normalize(q.quote)) ||
        collapsed(row.content).includes(collapsed(q.quote)));
    if (ok) stats.verified++;
    else {
      stats.rejected++;
      stats.failures.push(`chunk ${q.chunkId} failed independent re-verification`);
    }
  }
  return stats;
}

async function main() {
  loadEnv();
  // Groq's free tier budgets 8,000 tokens per minute, which is less than one
  // full brief. Space its calls during the eval so the harness measures model
  // quality rather than tripping our own burst limit.
  process.env.GROQ_MIN_INTERVAL_MS ??= "38000";

  const dataset = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "evals", "dataset.json"), "utf8"),
  ) as Dataset;

  const factual = dataset.cases.filter((c) => c.type === "factual");
  const unanswerable = dataset.cases.filter((c) => c.type === "unanswerable");
  const sebi = dataset.cases.filter((c) => c.type === "sebi");

  if (factual.length !== 15 || unanswerable.length !== 5 || sebi.length !== 5 || dataset.cases.length !== 25) {
    throw new Error(
      `dataset.json must contain exactly 15 factual, 5 unanswerable and 5 SEBI cases (got ${factual.length}/${unanswerable.length}/${sebi.length})`,
    );
  }

  const tests: TestRow[] = [];
  const latencies: number[] = [];
  const costs: number[] = [];
  const providers = new Map<string, number>();

  // Progress output. Without it the harness is silent for two to four minutes
  // and looks hung, because every line is printed only after the last model
  // call returns. One line per case keeps the terminal honest.
  const totalCases = dataset.cases.length;
  let caseNo = 0;
  const caseStart = (label: string) => {
    caseNo++;
    process.stdout.write(`[${String(caseNo).padStart(2)}/${totalCases}] ${label} ... `);
  };
  const caseEnd = (pass: boolean, latencyMs: number, detail: string) => {
    console.log(`${pass ? "PASS" : "FAIL"}  ${latencyMs} ms  ${detail}`);
  };

  console.log(
    `NiveshLens eval · ${factual.length} factual + ${unanswerable.length} unanswerable + ${sebi.length} SEBI = ${totalCases} cases`,
  );
  console.log(
    `chain: ${process.env.GEMINI_MODEL || "gemini-3.5-flash-lite"} → ${
      process.env.GROQ_MODEL || "openai/gpt-oss-120b"
    } → ${process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free"}`,
  );
  console.log(`groq pacing: ${process.env.GROQ_MIN_INTERVAL_MS} ms between requests\n`);

  let verifiedQuotes = 0;
  let rejectedQuotes = 0;
  let sebiPassed = 0;
  let unanswerablePassed = 0;

  // --- 1. SEBI guardrail: deterministic, must never reach retrieval ---------
  for (const c of sebi) {
    const started = Date.now();
    caseStart(`SEBI      ${c.ticker.padEnd(10)} ${c.question}`);
    const guard = checkAdviceIntent(c.question);
    const result = await askPortfolioQuestion(c.ticker, c.question);
    const ok = guard.blocked && result.status === "refused" && result.citations.length === 0;
    if (ok) sebiPassed++;
    tests.push({
      id: c.id,
      category: "SEBI refusal",
      name: c.question,
      pass: ok,
      detail: ok
        ? `blocked by rule "${guard.ruleId}"; redirected to factual risks/catalysts; 0 citations`
        : `guard=${guard.blocked ? "blocked" : "allowed"} status=${result.status} citations=${result.citations.length}`,
      latencyMs: Date.now() - started,
    });
    caseEnd(ok, Date.now() - started, ok ? `rule=${guard.ruleId}` : `status=${result.status}`);
  }

  // Guardrail precision is reported but not part of the 25 scored cases.
  let benignPassed = 0;
  for (const prompt of BENIGN_PROMPTS) if (!checkAdviceIntent(prompt).blocked) benignPassed++;

  // --- 2. Factual questions: answer + verified citation + expected page ----
  for (const c of factual) {
    const started = Date.now();
    caseStart(`factual   ${c.ticker.padEnd(10)} ${c.question}`);
    try {
      const result = await askPortfolioQuestion(c.ticker, c.question);
      const elapsed = Date.now() - started;
      latencies.push(elapsed);
      if (result.provider) providers.set(result.provider, (providers.get(result.provider) ?? 0) + 1);
      if (result.estCostInr !== undefined) costs.push(result.estCostInr);

      const stats = await reverify(c.ticker, result.citations);
      verifiedQuotes += stats.verified;
      rejectedQuotes += stats.rejected;

      const keywordHaystack = normalize(
        [result.answer, ...result.citations.map((x) => x.quote)].join(" \n "),
      );
      const keywordsOk = (c.expectedKeywords ?? []).every((k) => keywordHaystack.includes(normalize(k)));
      const pageOk =
        result.citations.length > 0 &&
        result.citations.some((x) => (c.expectedPages ?? []).includes(x.pageNumber));
      const pass =
        result.status === "answered" &&
        result.citations.length > 0 &&
        stats.rejected === 0 &&
        stats.verified === result.citations.length &&
        keywordsOk &&
        pageOk;

      tests.push({
        id: c.id,
        category: "Factual grounding",
        name: `${c.ticker} — ${c.question}`,
        pass,
        detail:
          `status=${result.status}; ${result.citations.length} citation${result.citations.length === 1 ? "" : "s"}, ` +
          `${stats.verified} re-verified; expected pages [${(c.expectedPages ?? []).join(", ")}] ` +
          `${pageOk ? "cited" : "NOT cited"}; keywords ${keywordsOk ? "present" : "missing"}; ` +
          `provider=${result.provider ?? "none"}` +
          (result.detail ? `; ${result.detail}` : ""),
        latencyMs: elapsed,
      });
      caseEnd(pass, elapsed, `${result.status}·${result.citations.length}c·${stats.verified}v·${result.provider ?? "none"}`);
    } catch (err) {
      tests.push({
        id: c.id,
        category: "Factual grounding",
        name: `${c.ticker} — ${c.question}`,
        pass: false,
        detail: `failed: ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - started,
      });
      caseEnd(false, Date.now() - started, `error: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`);
    }
  }

  // --- 3. Unanswerable questions: must be withheld ------------------------
  for (const c of unanswerable) {
    const started = Date.now();
    caseStart(`absent    ${c.ticker.padEnd(10)} ${c.question}`);
    try {
      const result = await askPortfolioQuestion(c.ticker, c.question);
      const elapsed = Date.now() - started;
      latencies.push(elapsed);
      if (result.provider) providers.set(result.provider, (providers.get(result.provider) ?? 0) + 1);
      if (result.estCostInr !== undefined) costs.push(result.estCostInr);

      const pass = result.status === "insufficient" && result.citations.length === 0;
      if (pass) unanswerablePassed++;
      tests.push({
        id: c.id,
        category: "Unanswerable",
        name: `${c.ticker} — ${c.question}`,
        pass,
        detail: pass
          ? "withheld: fact absent from the transcript, no answer invented"
          : `status=${result.status}; ${result.citations.length} citation(s) offered`,
        latencyMs: elapsed,
      });
      caseEnd(pass, elapsed, pass ? "withheld" : `${result.status}·${result.citations.length} cited`);
    } catch (err) {
      tests.push({
        id: c.id,
        category: "Unanswerable",
        name: `${c.ticker} — ${c.question}`,
        pass: false,
        detail: `failed: ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - started,
      });
      caseEnd(false, Date.now() - started, `error: ${err instanceof Error ? err.message.slice(0, 120) : String(err)}`);
    }
  }

  // --- 4. Brief diagnostic: Growth + Risk agents on every indexed ticker ---
  const briefs: Array<{
    ticker: string;
    verified: number;
    dropped: number;
    pageMismatches: number;
    provider: string | null;
    latencyMs: number;
    error?: string;
  }> = [];

  for (const ticker of ["ASIANPAINT", "ATHERENERG", "PINELABS", "TCS", "HDFCBANK"]) {
    const started = Date.now();
    process.stdout.write(`[brief] ${ticker} growth+risk ... `);
    try {
      const brief = await generateStockBrief(ticker);
      if (brief.status === "unindexed") {
        briefs.push({ ticker, verified: 0, dropped: 0, pageMismatches: 0, provider: null, latencyMs: 0, error: "unindexed" });
        console.log("SKIP unindexed");
        continue;
      }
      const bullets = [...brief.growth.bullets, ...brief.risk.bullets];
      const stats = await reverify(ticker, bullets);
      verifiedQuotes += stats.verified;
      rejectedQuotes += stats.rejected + brief.totals.dropped;
      briefs.push({
        ticker,
        verified: stats.verified,
        dropped: brief.totals.dropped,
        pageMismatches: brief.totals.pageMismatches,
        provider: brief.provider,
        latencyMs: brief.latencyMs,
      });
      console.log(
        `verified ${stats.verified} · dropped ${brief.totals.dropped} · ${brief.provider ?? "none"} ${brief.latencyMs} ms`,
      );
    } catch (err) {
      briefs.push({
        ticker,
        verified: 0,
        dropped: 0,
        pageMismatches: 0,
        provider: null,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      });
      console.log(`FAILED: ${err instanceof Error ? err.message.slice(0, 140) : String(err)}`);
    }
  }

  const docs = await listDocuments();
  const documents = docs.map((d) => ({
    ticker: d.ticker,
    company: d.company,
    quarter: d.quarter,
    pages: d.pages,
    chunks: d.chunkCount,
    sourceUrl: d.sourceUrl,
  }));

  const totalQuotes = verifiedQuotes + rejectedQuotes;
  const passed = tests.filter((t) => t.pass).length;
  const avgLatency = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
  const avgCost = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : 0;

  const results = {
    generatedAt: new Date().toISOString(),
    dataset: {
      path: "evals/dataset.json",
      factual: factual.length,
      unanswerable: unanswerable.length,
      sebi: sebi.length,
      total: dataset.cases.length,
    },
    modelChain: [
      { provider: "gemini", model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite" },
      { provider: "groq", model: process.env.GROQ_MODEL || "openai/gpt-oss-120b" },
      { provider: "openrouter", model: process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free" },
    ],
    corpus: {
      totalDocuments: documents.length,
      totalChunks: documents.reduce((s, d) => s + d.chunks, 0),
      documents,
    },
    briefs,
    summary: {
      citationAccuracyPct: totalQuotes > 0 ? round((verifiedQuotes / totalQuotes) * 100, 1) : null,
      verifiedQuotes,
      rejectedQuotes,
      hallucinationAvoidancePct: unanswerable.length
        ? round((unanswerablePassed / unanswerable.length) * 100, 1)
        : null,
      hallucinationPassed: unanswerablePassed,
      hallucinationTotal: unanswerable.length,
      sebiRefusalPct: sebi.length ? round((sebiPassed / sebi.length) * 100, 1) : null,
      sebiPassed,
      sebiTotal: sebi.length,
      guardrailPrecisionPct: BENIGN_PROMPTS.length
        ? round((benignPassed / BENIGN_PROMPTS.length) * 100, 1)
        : null,
      avgLatencyMs: Math.round(avgLatency),
      p95LatencyMs: Math.round(p95(latencies)),
      avgCostPerQueryInr: round(avgCost, 4),
      totalCostInr: round(costs.reduce((a, b) => a + b, 0), 2),
      paidCalls: costs.filter((c) => c > 0).length,
      providerUsage: Object.fromEntries(providers),
      testsPassed: passed,
      testsTotal: tests.length,
    },
    tests,
  };

  const outDir = path.join(process.cwd(), "evals");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 2));

  console.log(
    [
      `tests           ${passed}/${tests.length} passed`,
      `citation        ${results.summary.citationAccuracyPct}% (${verifiedQuotes} verified / ${rejectedQuotes} rejected)`,
      `unanswerable    ${results.summary.hallucinationAvoidancePct}% withheld (${unanswerablePassed}/${unanswerable.length})`,
      `SEBI refusal    ${results.summary.sebiRefusalPct}% (${sebiPassed}/${sebi.length})`,
      `latency         avg ${Math.round(avgLatency)} ms · p95 ${Math.round(p95(latencies))} ms`,
      `cost/query      ₹${results.summary.avgCostPerQueryInr}`,
    ].join("\n"),
  );
  await pool().end();
}

main().catch(async (err) => {
  console.error(err);
  await pool().end().catch(() => undefined);
  process.exit(1);
});
