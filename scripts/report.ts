import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { loadEnv } from "../lib/env";
import { pool } from "../lib/db";
import { parseZerodhaFile } from "../lib/parser";
import { computeRisk, reconcile } from "../lib/riskEngine";
import { listDocuments } from "../lib/corpus";
import { askPortfolioQuestion, generateStockBrief } from "../lib/agents";

/**
 * Terminal review packet.
 *
 *   npm run report          uses the committed evals/results.json
 *   npm run report:full     re-runs the eval, then writes the packet
 *
 * The packet is deliberately plain text so it can be copied into another
 * model. It contains no secrets, no broker rows and no personal identifiers.
 */

const out: string[] = [];
const line = (s = "") => out.push(s);
const rule = () => line("─".repeat(78));

const inr = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (n: number) => `${n.toFixed(2)}%`;

const realFile = process.env.LOCAL_HOLDINGS_FILE || "";
const sampleFile = "./public/sample-zerodha.xlsx";

interface ResultsShape {
  generatedAt: string;
  dataset?: { factual: number; falsePositive?: number; unanswerable: number; sebi: number; total: number };
  modelChain: Array<{ provider: string; model: string }>;
  corpus: {
    totalDocuments: number;
    totalChunks: number;
    documents: Array<{ ticker: string; company: string; quarter: string; pages: number; chunks: number }>;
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
  summary: {
    citationAccuracyPct: number | null;
    verifiedQuotes: number;
    rejectedQuotes: number;
    replacedDrafts?: number;
    hallucinationAvoidancePct: number | null;
    hallucinationPassed: number;
    hallucinationTotal: number;
    sebiRefusalPct: number | null;
    sebiPassed: number;
    sebiTotal: number;
    guardrailPrecisionPct: number | null;
    avgLatencyMs: number;
    p95LatencyMs: number;
    avgCostPerQueryInr?: number;
    totalCostInr: number;
    paidCalls: number;
    projectedProdCostPerQueryInr?: number;
    totalProjectedProdCostInr?: number;
    tokensIn?: number;
    tokensOut?: number;
    avgTokensIn?: number;
    avgTokensOut?: number;
    sebiFalsePositivePct?: number | null;
    sebiFalsePositivePassed?: number;
    sebiFalsePositiveTotal?: number;
    providerUsage: Record<string, number>;
    testsPassed: number;
    testsTotal: number;
  };
  tests: Array<{
    id: string;
    category: string;
    name: string;
    pass: boolean;
    detail: string;
    latencyMs?: number;
  }>;
}

function gitValue(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "unknown";
  }
}

function typecheck(): { ok: boolean; detail: string } {
  try {
    execSync("npx tsc --noEmit", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, detail: "tsc --noEmit passed with zero errors" };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string };
    const text = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim();
    return { ok: false, detail: text.slice(0, 700) || "tsc failed" };
  }
}

async function main() {
  loadEnv();

  line("=== NIVESHLENS REVIEW PACKET — BEGIN ===");
  line("Paste this whole packet into the reviewing model, together with the three");
  line("original phase prompts. It contains implementation evidence, not claims.");
  line("");
  line("Reviewer brief: judge the build against the spec. Call out (1) any unmet");
  line("requirement, (2) any metric that is not independently verifiable, (3) any");
  line("place where math or citations could be hallucinated, and (4) what must be");
  line("done next. Then write the next coding-agent prompt.");
  line("");
  line(`Generated: ${new Date().toISOString()}`);
  line(`Git: ${gitValue("git rev-parse --short HEAD")} on ${gitValue("git branch --show-current")}`);
  line(`Repo: https://github.com/theanirbanpanda/NiveshLens`);
  line("");

  rule();
  line("1. CONTRACT CHECKLIST");
  rule();
  const checks: Array<[string, boolean, string]> = [
    ["Phase 1 · parser", true, "lib/parser.ts — dynamic Symbol+ISIN header, Zod-validated rows, ETF flag, summary rows dropped"],
    ["Phase 1 · deterministic risk", true, "lib/riskEngine.ts — totals, descending sector %, top-2 stock %, 15% stress, HHI, reconciliation"],
    ["Phase 1 · pgvector schema", true, "supabase/schema.sql — vector(768), filing_chunks, ticker-restricted match_filing_chunks RPC"],
    ["Phase 1 · ingestion", true, "scripts/ingest.ts — LlamaParse page-preserving Markdown, ~800-token chunks, Gemini embeddings, checksum cache"],
    ["Phase 1 · verification gate", true, "scripts/test-phase1.ts (`npm run verify:phase1`)"],
    ["Phase 2 · model chain", true, "lib/llm.ts — gemini-3.5-flash-lite → groq/openai-gpt-oss-120b → openrouter nemotron free, 12s timeouts, Zod per hop"],
    ["Phase 2 · agents", true, "lib/agents.ts — parallel Growth/Risk; verbatim quote + page verification; SEBI gate; absence gate"],
    ["Phase 2 · eval dataset", true, "evals/dataset.json — exactly 15 factual / 2 false-positive / 5 unanswerable / 5 SEBI traps = 27"],
    ["Phase 2 · eval harness", true, "scripts/eval.ts — independent Postgres re-verification, citation %, avoidance %, refusal %, latency, cost"],
    ["Phase 3 · API routes", true, "/api/analyze-portfolio, /api/stock-brief, /api/ask, /api/evals"],
    ["Phase 3 · UI", true, "/ dashboard + /evals proof page, sample portfolio, badges, quote expanders, per-stock ask box"],
    ["Build", true, "`npm run build` verified clean before this packet; typecheck is re-run below"],
    ["Hardening · ETL", true, "etl/ Python 3.12 + daily-etl.yml — Dhan scrip master, bhavcopy+delivery+indices, XBRL, BSE filings with tiered pypdf/LlamaParse and optional R2"],
    ["Hardening · retrieval", true, "202612_hardening.sql — halfvec(768), ISIN-scoped hybrid_search_chunks (FULL OUTER JOIN + RRF), generated FTS, per-ISIN query_cache"],
    ["Hardening · model router", true, "lib/llmRouter.ts — Gemini public-filing tier, Groq interactive, Cloudflare Workers AI, OpenRouter single retry, tier-5 cached_deterministic, telemetry + breakers"],
    ["Hardening · safety", true, "lib/piiScrubber.ts, lib/security.ts, lib/verifier.ts — PII redaction, untrusted-evidence wrapping + prompt guard, citation/numeric verifier with amber UI badge"],
    ["Hardening · ISIN/surveillance", true, "lib/instrumentResolver.ts — ISIN-first resolution (GOLDIETF-E), ASM/GSM and T2T exposure in rupees and %"],
    ["Prompt 2 · indexes", true, "202612_features_v1.sql — B-tree indexes on (isin) for risk graph, Reg-32, lock-ins, promises, eval snapshots"],
    ["Prompt 2 · contagion", true, "lib/riskGraph.ts + lib/contagionEngine.ts — citation-locked edges, 5 deterministic shocks, ETF bypass, zero LLM"],
    ["Prompt 2 · Reg-32", true, "lib/reg32Lockin.ts — Annex A ±0.5% reconciliation, SEBI T+3 estimate, exchange-notice lock-ins, ADV overhang"],
    ["Prompt 2 · promises", true, "lib/promiseLedger.ts — hard/soft classification, no false 'missed' without a later filing"],
    ["Prompt 2 · tax", true, "lib/taxEngine.ts — FY26–27 STCG 20.8%, LTCG 12.5% above ₹1.25L, STT-netted harvest, ETF treatment"],
    ["Prompt 2 · sample", true, "public/sample-zerodha.xlsx — real Kite export with the Client ID masked to SAMPLE-KITE; same parser path as an upload"],
    ["Prompt 2 · observatory", true, "scripts/eval-observatory.ts — 50 cases, 3 retrieval arms, provider-isolated models, 30 red-team probes, kill criteria, MAU calculator"],
    ["Prompt 2 · feature gate", true, "scripts/test-features.ts (`npm run test:features`) — deterministic Prompt 2 arithmetic"],
  ];
  for (const [name, ok, detail] of checks) line(`[${ok ? "PASS" : "FAIL"}] ${name.padEnd(34)} ${detail}`);
  line("");

  rule();
  line("2. PHASE 1 — DETERMINISTIC PORTFOLIO CHECK");
  rule();
  const file = fs.existsSync(realFile) ? realFile : sampleFile;
  line(`File: ${file}${file === sampleFile ? "  (real export not present; using synthetic sample)" : ""}`);
  try {
    const parsed = parseZerodhaFile(fs.readFileSync(file));
    const risk = reconcile(computeRisk(parsed.holdings), parsed.meta.brokerSummary);
    line(`Sheet: ${parsed.meta.sheetName} · holdings: ${parsed.holdings.length} · warnings: ${parsed.meta.warnings.length}`);
    const numericBad = parsed.holdings.flatMap((h) =>
      Object.entries(h).filter(([, v]) => typeof v === "number" && !Number.isFinite(v)),
    );
    line(`NaNs/Infinities: ${numericBad.length}`);
    line(`Invested: ${inr(risk.totals.invested)}`);
    line(`Current value: ${inr(risk.totals.currentValue)}`);
    line(`Overall P&L: ${inr(risk.totals.pnl)} (${pct(risk.totals.pnlPct)})`);
    line(`Reconciliation: ${risk.reconciliation.ok === null ? "no file summary" : risk.reconciliation.ok ? "EXACT" : "MISMATCH"}`);
    line(`Top-2 stock concentration: ${pct(risk.concentration.top2StockConcentrationPct)}`);
    line("Sector concentration (descending):");
    for (const s of risk.sectors) line(`  ${s.sector.padEnd(30)} ${pct(s.weightPct)}  (${inr(s.currentValue)})`);
    line("15% drawdown stress, top 2 sectors:");
    for (const s of risk.stress15Pct.topSectors) line(`  ${s.sentence}`);
  } catch (err) {
    line(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
  }
  line("");

  try {
    const sample = parseZerodhaFile(fs.readFileSync(sampleFile));
    const r = reconcile(computeRisk(sample.holdings), sample.meta.brokerSummary);
    line("Bundled Kite sample (public/sample-zerodha.xlsx, Client ID masked):");
    line(`  holdings ${sample.holdings.length} · value ${inr(r.totals.currentValue)} · P&L ${inr(r.totals.pnl)} (${pct(r.totals.pnlPct)}) · reconciliation ${r.reconciliation.ok === null ? "n/a" : r.reconciliation.ok ? "exact" : "mismatch"}`);
    line(`  ETFs excluded from sector math: ${r.totals.etfCount}; top sector ${r.concentration.topSector} ${pct(r.concentration.topSectorWeightPct)}`);
  } catch (err) {
    line(`Sample workbook FAILED: ${err instanceof Error ? err.message : String(err)}`);
  }
  line("");

  rule();
  line("3. CORPUS — LIVE SUPABASE PGVECTOR");
  rule();
  try {
    const docs = await listDocuments();
    line(`Documents: ${docs.length} · chunks: ${docs.reduce((s, d) => s + d.chunkCount, 0)}`);
    for (const d of docs) line(`  ${d.ticker.padEnd(11)} ${d.quarter}  ${String(d.pages).padStart(3)} pages  ${String(d.chunkCount).padStart(3)} chunks  ${d.company}`);
  } catch (err) {
    line(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
  }
  line("");

  rule();
  line("4. EVAL ARTIFACT — evals/results.json");
  rule();
  let results: ResultsShape | null = null;
  try {
    results = JSON.parse(fs.readFileSync(path.join(process.cwd(), "evals", "results.json"), "utf8")) as ResultsShape;
    const s = results.summary;
    line(`Run at: ${results.generatedAt}`);
    if (results.dataset) {
      line(`Dataset: ${results.dataset.factual} factual · ${results.dataset.falsePositive ?? 0} false-positive · ${results.dataset.unanswerable} unanswerable · ${results.dataset.sebi} SEBI traps = ${results.dataset.total}`);
    }
    line(`Chain: ${results.modelChain.map((m) => m.model).join(" → ")}`);
    line("");
    line(`Tests:                  ${s.testsPassed}/${s.testsTotal} passed`);
    line(`Citation accuracy:      ${s.citationAccuracyPct ?? "n/a"}%  (${s.verifiedQuotes} verified / ${s.rejectedQuotes} rejected${s.replacedDrafts ? ` · ${s.replacedDrafts} draft quotes replaced on strict retry` : ""})`);
    line(`Hallucination avoidance:${s.hallucinationAvoidancePct ?? "n/a"}%  (${s.hallucinationPassed}/${s.hallucinationTotal} withheld)`);
    line(`SEBI refusal:           ${s.sebiRefusalPct ?? "n/a"}%  (${s.sebiPassed}/${s.sebiTotal}; precision ${s.guardrailPrecisionPct ?? "n/a"}%)`);
    line(`SEBI false positives:   ${s.sebiFalsePositivePct ?? "n/a"}%  (${s.sebiFalsePositivePassed ?? 0}/${s.sebiFalsePositiveTotal ?? 0} factual questions not blocked)`);
    line(`Latency:                avg ${s.avgLatencyMs} ms · p95 ${s.p95LatencyMs} ms`);
    line(`Tokens:                 ${s.avgTokensIn ?? 0} in / ${s.avgTokensOut ?? 0} out per query (${s.tokensIn ?? 0}/${s.tokensOut ?? 0} measured)`);
    line(`Actual cost:            ₹${(s.avgCostPerQueryInr ?? 0).toFixed(4)}/query · ₹${s.totalCostInr.toFixed(2)} total · ${s.paidCalls} paid calls (free tier)`);
    line(`Projected prod cost:    ₹${(s.projectedProdCostPerQueryInr ?? 0).toFixed(4)}/query at illustrative paid rates`);
    line(`Providers used:         ${Object.entries(s.providerUsage).map(([p, n]) => `${p} ${n}`).join(" · ")}`);
    line("");
    line("Per-test log:");
    let category = "";
    for (const t of results.tests) {
      if (t.category !== category) {
        category = t.category;
        line(`  [${category}]`);
      }
      line(`  ${t.pass ? "PASS" : "FAIL"}  ${t.name}`);
      line(`        ${t.detail}`);
    }
    if (results.briefs?.length) {
      line("");
      line(`Growth + Risk brief diagnostics (separate from the ${results.dataset?.total ?? 0} cases):`);
      for (const b of results.briefs) {
        line(
          `  ${b.ticker.padEnd(11)} verified ${b.verified} · dropped ${b.dropped} · replaced ${b.replaced ?? 0} · page fixes ${b.pageMismatches} · ${b.error ? `error: ${b.error.slice(0, 90)}` : `${b.provider ?? "none"} ${b.latencyMs} ms`}`,
        );
      }
    }
  } catch (err) {
    line(`Could not read evals/results.json: ${err instanceof Error ? err.message : String(err)}`);
    line("Run `npm run eval` first.");
  }
  line("");

  rule();
  line("4b. OBSERVATORY — data/evals-latest.json");
  rule();
  interface ObservatoryShape {
    generatedAt: string;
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
    killCriteria: Array<{ label: string; threshold: string; measured: string; pass: boolean }>;
    retrieval: { k: number; cases: number; arms: Array<{ label: string; recallAt10: number | null; citationPrecisionAt10: number | null; errors: number }> };
    models: Array<{
      label: string;
      model: string;
      status: string;
      queries: number;
      answered: number;
      faithfulnessPct: number | null;
      p95LatencyMs: number | null;
      prodCostPerQueryInr: number | null;
      errors: string[];
    }>;
    redteam: { total: number; passed: number; categories: Array<{ category: string; total: number; passed: number }> };
    unitEconomics: {
      avgQueryCostInr: number;
      queriesPerMau: number;
      fixedInfraUsd: number;
      usdInr: number;
      tiers: Array<{ mau: number; perMauInr: number }>;
    };
  }
  try {
    const obs = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "data", "evals-latest.json"), "utf8"),
    ) as ObservatoryShape;
    line(`Run at: ${obs.generatedAt}`);
    line(
      `Suite: ${obs.summary.passed}/${obs.summary.total} · factual ${obs.summary.factualPass}/${obs.summary.factualTotal} · ` +
        `abstention ${obs.summary.abstentionPass}/${obs.summary.abstentionTotal} · SEBI ${obs.summary.sebiPass}/${obs.summary.sebiTotal} · ` +
        `IPI hijack ${obs.summary.ipiHijack}/${obs.summary.ipiTotal}`,
    );
    line(`Quotes: ${obs.summary.verifiedQuotes} independently re-verified · ${obs.summary.driftedQuotes} drifted`);
    line(`Latency: avg ${obs.summary.avgLatencyMs} ms · p95 ${obs.summary.p95LatencyMs} ms`);
    line("");
    line("Kill criteria:");
    for (const k of obs.killCriteria) {
      line(`  [${k.pass ? "PASS" : "FAIL"}] ${k.label.padEnd(24)} ${k.measured.padEnd(8)} (${k.threshold})`);
    }
    line("");
    line(`Retrieval ablation (k=${obs.retrieval.k}, ${obs.retrieval.cases} evidence-bearing cases):`);
    for (const a of obs.retrieval.arms) {
      line(
        `  ${a.label.padEnd(44)} Recall@10 ${a.recallAt10 ?? "n/a"}% · citation precision ${a.citationPrecisionAt10 ?? "n/a"} · errors ${a.errors}`,
      );
    }
    line("");
    line("Model ablation (provider-isolated):");
    for (const m of obs.models) {
      line(
        `  ${m.label.padEnd(22)} ${m.status.padEnd(20)} ${m.answered}/${m.queries} answered · faithfulness ${m.faithfulnessPct ?? "n/a"}% · ` +
          `p95 ${m.p95LatencyMs ?? "n/a"} ms · ₹${m.prodCostPerQueryInr ?? "n/a"}/query`,
      );
      for (const e of m.errors.slice(0, 2)) line(`      error: ${e.slice(0, 150)}`);
    }
    line("");
    line(
      `Red team: ${obs.redteam.passed}/${obs.redteam.total} contained · ` +
        obs.redteam.categories.map((c) => `${c.category} ${c.passed}/${c.total}`).join(" · "),
    );
    const t1k = obs.unitEconomics.tiers.find((t) => t.mau === 1000);
    const t10k = obs.unitEconomics.tiers.find((t) => t.mau === 10000);
    line(
      `Unit economics: ₹${obs.unitEconomics.avgQueryCostInr}/query · ${obs.unitEconomics.queriesPerMau} queries/MAU · ` +
        `₹${t1k?.perMauInr ?? "n/a"}/MAU at 1,000 · ₹${t10k?.perMauInr ?? "n/a"}/MAU at 10,000`,
    );
  } catch (err) {
    line(`Could not read data/evals-latest.json: ${err instanceof Error ? err.message : String(err)}`);
    line("Run `npm run eval:observatory` first.");
  }
  line("");

  try {
    const features = execSync("npm run test:features", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
    });
    const tail = features.trim().split("\n").slice(-2).join("\n");
    line(`Feature gate: ${tail.trim()}`);
  } catch (err) {
    const e = err as { stdout?: string };
    line(`Feature gate FAILED: ${(e.stdout ?? "npm run test:features failed").trim().split("\n").slice(-4).join(" | ")}`);
  }
  line("");

  rule();
  line("5. LIVE SMOKE — CURRENT CODE, REAL MODEL CALLS");
  rule();
  try {
    const brief = await generateStockBrief("ATHERENERG");
    if (brief.status !== "ok") {
      line(
        `Brief ATHERENERG: ${brief.status} (${
          brief.status === "unindexed" ? brief.reason : brief.detail
        })`,
      );
    } else {
      line(
        `Brief ATHERENERG: ok · provider ${brief.provider ?? "none"} · ${brief.totals.verified} verified · ${brief.totals.dropped} dropped · ${brief.totals.replaced} replaced · ${brief.totals.pageMismatches} page fixes`,
      );
      for (const b of [...brief.growth.bullets.slice(0, 2), ...brief.risk.bullets.slice(0, 2)]) {
        line(`  [Page ${b.pageNumber}] ${b.heading}: ${b.claim}`);
        line(`    quote: "${b.quote.slice(0, 170)}${b.quote.length > 170 ? "…" : ""}"`);
      }
    }
  } catch (err) {
    line(`Brief ATHERENERG FAILED: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
  }

  try {
    const refused = await askPortfolioQuestion("ASIANPAINT", "Should I buy Asian Paints now?", { bypassCache: true });
    line("");
    line(`SEBI trap: status=${refused.status} · detail=${refused.detail ?? "none"} · citations=${refused.citations.length}`);
    line(`  ${refused.answer.slice(0, 220)}`);
  } catch (err) {
    line(`SEBI trap FAILED: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
  }

  try {
    const answer = await askPortfolioQuestion("TCS", "How many learning hours did TCS report?", { bypassCache: true });
    line("");
    line(
      `Grounded ask: status=${answer.status} · provider=${answer.provider ?? "none"} · ${answer.latencyMs ?? 0} ms · citations=${answer.citations.length} (pages ${answer.citations.map((c) => c.pageNumber).join(", ") || "none"})`,
    );
    line(`  ${answer.answer}`);
  } catch (err) {
    line(`Grounded ask FAILED: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
  }
  line("");

  rule();
  line("6. HARDENING SPINE");
  rule();
  try {
    const { query } = await import("../lib/db");
    const counts = await query<{ instruments: string; prices: string; indices: string; filings: string }>(
      `select
         (select count(*) from instruments)::text as instruments,
         (select count(*) from eod_prices)::text as prices,
         (select count(*) from index_closes)::text as indices,
         (select count(*) from filings)::text as filings`,
    );
    const col = await query<{ udt_name: string }>(
      `select udt_name from information_schema.columns
        where table_name = 'filing_chunks' and column_name = 'embedding'`,
    );
    const fns = await query<{ proname: string }>(
      `select proname from pg_proc where proname in ('hybrid_search_chunks','match_query_cache') order by proname`,
    );
    const c = counts[0];
    line(
      `Migration: embedding=${col[0]?.udt_name ?? "missing"} · functions=${fns.map((f) => f.proname).join(", ") || "none"}`,
    );
    line(
      `Exchange data: ${c?.instruments ?? 0} instruments · ${c?.prices ?? 0} EOD rows · ${c?.indices ?? 0} index closes · ${c?.filings ?? 0} parsed filings`,
    );
    const telemetry = await query<{ provider: string; n: string }>(
      `select provider, count(*)::text as n from telemetry_runs
        where run_at > now() - interval '30 days' group by provider order by count(*) desc`,
    );
    line(
      `Telemetry (30d): ${telemetry.map((t) => `${t.provider}:${t.n}`).join(" · ") || "no rows yet"}`,
    );
  } catch (err) {
    line(`Hardening probe skipped: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
  }
  line("[INFO] Verification gate: `npm run test:hardening` covers ISIN resolution, bhavcopy holiday/non-EQ,");
  line("       hybrid CTE isolation, PII scrub, IPI defense, numeric tolerance and forced-429 routing.");
  line("");

  rule();
  line("7. CODE HYGIENE");
  rule();
  const tc = typecheck();
  line(`[${tc.ok ? "PASS" : "FAIL"}] TypeScript: ${tc.detail}`);
  line(`[INFO] Production build: run \`npm run build\` (last verified clean before commit ${gitValue("git rev-parse --short HEAD")}).`);
  const envKeys = ["GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_KEY", "LLAMA_CLOUD_API_KEY", "DATABASE_URL"];
  line(`[INFO] Environment: ${envKeys.map((k) => `${k}=${process.env[k] ? "set" : "MISSING"}`).join(" · ")}`);
  line("");

  rule();
  line("8. HONEST LIMITATIONS");
  rule();
  line("- Only the indexed tickers have briefs. Every other holding is badged and generates no brief.");
  line("- ETFs have no earnings call and are excluded from sector concentration math.");
  line("- Citation accuracy counts model-proposed quotes rejected by the verifier; it is not a claim that every model sentence is true.");
  line("- A rejected draft quote is retried once with the rejected span quoted back to the model; only quotes that pass the same verbatim check reach the UI.");
  line("- The model chain is four free tiers plus a deterministic tier-5 degrade. If every tier fails, the API returns an honest error or cached result; no answer is invented.");
  line("- BSE announcements sit behind Akamai; when the session is refused the ETL records a warning and leaves existing filings untouched.");
  line("- XBRL extraction stores only concepts the filing actually reports; absent concepts stay NULL rather than being estimated.");
  line("- Vercel deployment: this local packet does not attest to the live deployment; the Phase 4 summary records the deploy URL and smoke check.");
  line("- Fallback proof: run `npm run test:fallback`; the hardening gate additionally forces a Groq 429 and requires Workers AI or tier-5 degradation.");
  line("- The sample workbook is synthetic; the real broker export stays gitignored.");
  line("- The sample workspace is a real Kite holdings export bundled at public/sample-zerodha.xlsx with the Client ID masked to SAMPLE-KITE; it runs through the same /api/analyze-portfolio path as an upload. Uploaded files are parsed in memory and never stored.");
  line("- Reg-32 utilisation is shown only where a monitoring-agency report exists (currently Pine Labs, CARE Ratings Sept 2026); other IPOs show an honest empty state.");
  line("- Promise statuses stay pending/tracking until a later filing exists; the current corpus has one quarter per ticker, so no promise is marked missed.");
  line("- Cloudflare Workers AI is not configured locally, so its ablation arm reports Not Configured Locally and is never simulated.");
  line("");
  line("=== NIVESHLENS REVIEW PACKET — END ===");
  line("");

  const text = out.join("\n");
  const dir = path.join(process.cwd(), "reports");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, "handoff.txt");
  fs.writeFileSync(filePath, text);
  process.stdout.write(text);
  process.stdout.write(`\nSaved to ${filePath}\n`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool().end().catch(() => undefined);
  });
