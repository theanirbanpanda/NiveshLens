import { z } from "zod";
import { loadEnv } from "../lib/env";
import { callLLMWithFallback, MODEL_CHAIN, type LLMResult } from "../lib/llm";

/**
 * Live fallback proof.
 *
 * This script does not mock anything. It deliberately breaks the credentials of
 * the earlier hops and lets lib/llm.ts walk the chain exactly as production
 * would, so the provider that answers is the provider that actually answered.
 *
 *   Test 2  hop 1 (Gemini) key invalid        -> hop 2 (Groq) must answer
 *   Test 3  hop 1 + hop 2 keys invalid        -> hop 3 (OpenRouter) must answer
 *
 * Each returned payload is parsed by the same Zod schema the chain enforces,
 * and the script asserts that the reported provider matches the expected hop.
 * If a hop silently substituted a canned/mock answer, the provider field would
 * not match and the test would fail.
 */

const AnswerSchema = z.object({
  answer: z.literal("ok"),
  reason: z.string().min(3).max(120),
});

const SYSTEM =
  "You are a health check. Reply with JSON only, exactly: " +
  '{"answer":"ok","reason":"<one short sentence>"}. Do not add prose.';

const USER =
  "Confirm you are reachable. Return the JSON object now. " +
  "Any short factual reason is fine, for example: schema validation works.";

const TIMEOUT_MS = process.env.LLM_TIMEOUT_MS ?? "60000";

interface HopRow {
  label: string;
  expectedProvider: string;
  expectedModel: string;
  result?: LLMResult<z.infer<typeof AnswerSchema>>;
  error?: string;
  latencyMs: number;
  pass: boolean;
  detail: string;
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message.replace(/\s+/g, " ").slice(0, 220);
  return String(err).slice(0, 220);
}

function printRow(row: HopRow): void {
  const provider = row.result?.provider ?? "—";
  const model = row.result?.model ?? "—";
  const tokens = row.result ? `${row.result.tokensIn}/${row.result.tokensOut}` : "—";
  console.log(
    [
      `${row.pass ? "PASS" : "FAIL"}  ${row.label}`,
      `      expected  ${row.expectedProvider} (${row.expectedModel})`,
      `      provider  ${provider}`,
      `      model     ${model}`,
      `      latency   ${row.latencyMs} ms`,
      `      tokens    ${tokens} in/out`,
      `      schema    ${row.result ? "Zod-valid JSON" : "no valid payload"}`,
      `      detail    ${row.detail}`,
    ].join("\n"),
  );
}

async function runHop(
  label: string,
  expectedProvider: "groq" | "cloudflare" | "openrouter",
  breakCredentials: () => void,
): Promise<HopRow> {
  const model = MODEL_CHAIN.find((h) => h.provider === expectedProvider)!.model;
  breakCredentials();
  const started = Date.now();
  try {
    const result = await callLLMWithFallback(SYSTEM, USER, AnswerSchema);
    const latencyMs = Date.now() - started;
    const providerOk = result.provider === expectedProvider;
    const modelOk = result.model === model;
    const payloadOk = result.data.answer === "ok" && result.data.reason.length >= 3;
    const pass = providerOk && modelOk && payloadOk;
    return {
      label,
      expectedProvider,
      expectedModel: model,
      result,
      latencyMs,
      pass,
      detail: pass
        ? `answered by ${result.provider}; ${result.data.reason}`
        : `wrong hop: provider=${result.provider} model=${result.model} payload=${JSON.stringify(result.data)}`,
    };
  } catch (err) {
    return {
      label,
      expectedProvider,
      expectedModel: model,
      error: describeError(err),
      latencyMs: Date.now() - started,
      pass: false,
      detail: `chain exhausted without a valid ${expectedProvider} answer: ${describeError(err)}`,
    };
  }
}

async function main() {
  loadEnv();

  if (!process.env.GEMINI_API_KEY || !process.env.GROQ_API_KEY || !process.env.OPENROUTER_API_KEY) {
    throw new Error("GEMINI_API_KEY, GROQ_API_KEY and OPENROUTER_API_KEY are required in .env.local.");
  }

  // Give the free OpenRouter model room to answer; production keeps 12s.
  process.env.LLM_TIMEOUT_MS = TIMEOUT_MS;

  const realKeys = {
    gemini: process.env.GEMINI_API_KEY,
    groq: process.env.GROQ_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY,
  };

  const breakAll = () => {
    process.env.GEMINI_API_KEY = "forced-failure-invalid-key";
    process.env.GROQ_API_KEY = "forced-failure-invalid-key";
    process.env.OPENROUTER_API_KEY = realKeys.openrouter;
  };

  // Tier 2B sits between Groq and OpenRouter. It is optional infrastructure: if
  // Cloudflare is configured the proof must land there, otherwise OpenRouter.
  const tier2b = Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
  const expectedThird = tier2b ? "cloudflare" : "openrouter";

  console.log("NiveshLens fallback proof · live providers, no mocks");
  console.log(
    `chain: ${MODEL_CHAIN.map((h) => `${h.provider}(${h.model})`).join(" → ")} · timeout ${TIMEOUT_MS} ms\n`,
  );

  const rows: HopRow[] = [];

  rows.push(
    await runHop("Hop 2 · Groq answers after Gemini is force-failed", "groq", () => {
      process.env.GEMINI_API_KEY = "forced-failure-invalid-key";
      process.env.GROQ_API_KEY = realKeys.groq;
      process.env.OPENROUTER_API_KEY = realKeys.openrouter;
    }),
  );

  rows.push(
    await runHop(
      tier2b
        ? "Hop 3 · Cloudflare Workers AI answers after Gemini and Groq are force-failed"
        : "Hop 4 · OpenRouter answers after Gemini and Groq are force-failed",
      expectedThird,
      breakAll,
    ),
  );

  // Restore for anything else that runs in this process.
  process.env.GEMINI_API_KEY = realKeys.gemini;
  process.env.GROQ_API_KEY = realKeys.groq;
  process.env.OPENROUTER_API_KEY = realKeys.openrouter;

  rows.forEach((row) => {
    printRow(row);
    console.log("");
  });

  const failures = rows.filter((r) => !r.pass);
  if (failures.length > 0) {
    console.error(`Fallback proof FAILED: ${failures.length}/${rows.length} hop(s) did not answer as expected.`);
    process.exit(1);
  }

  console.log(
    `Fallback proof PASSED: ${rows.length}/${rows.length} live fallback hops returned Zod-valid JSON ` +
      "from the expected provider, with zero mocks.",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
