import { GoogleGenerativeAI } from "@google/generative-ai";
import OpenAI from "openai";
import { z } from "zod";
import { requireEnv } from "./env";

/**
 * Approved, live-verified three-hop model chain.
 *
 *   gemini-3.5-flash-lite  ->  groq/openai-gpt-oss-120b  ->  openrouter free
 *
 * Every hop is re-validated with the caller's Zod schema. Fallback is triggered
 * by 429, 503, a >12s timeout, network failure, or schema failure. If all three
 * hops fail, we throw: the product surfaces "analysis unavailable" instead of
 * inventing an answer. There is no mock path anywhere in this file.
 */

export const MODEL_CHAIN = [
  { provider: "gemini", model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite" },
  { provider: "groq", model: process.env.GROQ_MODEL || "openai/gpt-oss-120b" },
  {
    provider: "openrouter",
    model: process.env.OPENROUTER_MODEL || "nvidia/nemotron-3-ultra-550b-a55b:free",
  },
] as const;

export type Provider = (typeof MODEL_CHAIN)[number]["provider"];

const timeoutMs = () => Number(process.env.LLM_TIMEOUT_MS ?? 12_000);
const MAX_OUTPUT_TOKENS = 2048;

/** Stated USD->INR rate; read lazily so scripts can load .env.local first. */
const inrPerUsd = () => Number(process.env.INR_PER_USD ?? 88.5);

/**
 * Marginal price in USD per 1M tokens for the credentials we issued.
 * All three hops are on free tiers, so marginal cost is genuinely ₹0 per call.
 * Token counts are still measured, so /evals can show real usage next to this.
 */
const PRICING: Record<string, { input: number; output: number }> = {
  "gemini-3.5-flash-lite": { input: 0, output: 0 },
  "openai/gpt-oss-120b": { input: 0, output: 0 },
  "nvidia/nemotron-3-ultra-550b-a55b:free": { input: 0, output: 0 },
};

/**
 * ILLUSTRATIVE paid-tier rates, USD per 1M tokens. These are not a quote and
 * are not charged to anyone: they exist so /evals can answer "what would this
 * cost per query if the free tiers ended?". Override with PROD_*_IN / _OUT.
 */
const PROJECTED_PRICING: Record<string, { input: number; output: number }> = {
  "gemini-3.5-flash-lite": {
    input: Number(process.env.PROD_GEMINI_INPUT_USD ?? 0.1),
    output: Number(process.env.PROD_GEMINI_OUTPUT_USD ?? 0.4),
  },
  "openai/gpt-oss-120b": {
    input: Number(process.env.PROD_GROQ_INPUT_USD ?? 0.15),
    output: Number(process.env.PROD_GROQ_OUTPUT_USD ?? 0.75),
  },
  "nvidia/nemotron-3-ultra-550b-a55b:free": {
    input: Number(process.env.PROD_OPENROUTER_INPUT_USD ?? 0.2),
    output: Number(process.env.PROD_OPENROUTER_OUTPUT_USD ?? 0.6),
  },
};

function usdToInr(usd: number): number {
  return Math.round(usd * inrPerUsd() * 10000) / 10000;
}

/** Cost of measured tokens at the given price table, in INR. */
export function tokenCostInr(
  model: string,
  tokensIn: number,
  tokensOut: number,
  table: "actual" | "projected" = "projected",
): number {
  const prices = (table === "actual" ? PRICING : PROJECTED_PRICING)[model];
  if (!prices) return 0;
  const usd = (tokensIn / 1e6) * prices.input + (tokensOut / 1e6) * prices.output;
  return usdToInr(usd);
}

export interface LLMResult<T> {
  data: T;
  provider: Provider;
  model: string;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  /** Measured cost on the credentials in use (free tiers -> 0). */
  estCostInr: number;
  /** Same tokens priced at illustrative paid-tier rates. */
  estProdCostInr: number;
}

export class AllProvidersFailed extends Error {
  constructor(readonly failures: Array<{ provider: string; model: string; reason: string; latencyMs: number }>) {
    super(
      "All model providers failed validation or were unavailable: " +
        failures.map((f) => `${f.provider}:${f.reason}`).join(" | "),
    );
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pulls the first JSON object/array out of a possibly chatty completion. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  if (start === -1) throw new Error("no JSON in completion");
  const opener = candidate[start];
  const closer = opener === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === opener) depth++;
    else if (ch === closer) {
      depth--;
      if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
    }
  }
  throw new Error("unterminated JSON in completion");
}

/** Minimal Zod -> Gemini responseSchema conversion for the shapes we use. */
export function toGeminiSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  const def = schema._def as { typeName: string; [k: string]: unknown };
  switch (def.typeName) {
    case "ZodObject": {
      const shape = (schema as z.ZodObject<z.ZodRawShape>).shape;
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = toGeminiSchema(value as z.ZodTypeAny);
        if (!(value as z.ZodTypeAny).isOptional()) required.push(key);
      }
      return { type: "object", properties, required };
    }
    case "ZodArray":
      return { type: "array", items: toGeminiSchema(def.type as z.ZodTypeAny) };
    case "ZodString":
      return { type: "string" };
    case "ZodNumber":
      return { type: "number" };
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodEnum":
      return { type: "string", enum: def.values as string[] };
    case "ZodOptional":
    case "ZodNullable":
    case "ZodDefault":
      return toGeminiSchema(def.innerType as z.ZodTypeAny);
    default:
      return { type: "string" };
  }
}

interface HopOutput {
  text: string;
  tokensIn: number;
  tokensOut: number;
}

/** Adapter 1: Google AI SDK, per-adapter config (no shared thinkingBudget). */
async function callGemini(systemPrompt: string, userPrompt: string, schema: z.ZodTypeAny): Promise<HopOutput> {
  const client = new GoogleGenerativeAI(requireEnv("GEMINI_API_KEY"));
  const model = client.getGenerativeModel(
    {
      model: MODEL_CHAIN[0].model,
      systemInstruction: systemPrompt,
    },
    { timeout: timeoutMs() },
  );

  const generationConfig = {
    temperature: 0,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    responseMimeType: "application/json",
    // The SDK passes this JSON schema through to the API unchanged.
    responseSchema: toGeminiSchema(schema) as never,
  };

  // Gemini flash-lite returns transient 503s under load. Retry those twice
  // before falling through to the next hop; a 503 is not a reason to show the
  // user an error when a two-second wait usually clears it.
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await model.generateContent({
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        generationConfig,
      });
      const response = result.response;
      const usage = response.usageMetadata;
      return {
        text: response.text(),
        tokensIn: usage?.promptTokenCount ?? 0,
        tokensOut: usage?.candidatesTokenCount ?? 0,
      };
    } catch (err) {
      lastError = err;
      const message = err instanceof Error ? err.message : String(err);
      const retryable = /\b(429|500|502|503|504)\b|overloaded|high demand/i.test(message);
      if (!retryable || attempt === 2) throw err;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastError;
}

/** Adapters 2 and 3: OpenAI-compatible SDKs with per-provider base URLs. */

/**
 * Optional global spacing between Groq requests. The free tier's 8,000 TPM
 * budget is smaller than one full brief, so the eval harness sets this to keep
 * its own burst from tripping the limit. Production leaves it at 0 and relies
 * on the fallback chain.
 */
let groqNextAt = 0;
async function groqGate(): Promise<void> {
  const interval = Number(process.env.GROQ_MIN_INTERVAL_MS ?? 0);
  if (!Number.isFinite(interval) || interval <= 0) return;
  const wait = groqNextAt - Date.now();
  if (wait > 0) await sleep(wait);
  groqNextAt = Date.now() + interval;
}

async function callOpenAiCompatible(
  provider: "groq" | "openrouter",
  systemPrompt: string,
  userPrompt: string,
): Promise<HopOutput> {
  const hop = MODEL_CHAIN.find((h) => h.provider === provider)!;
  const client = new OpenAI({
    apiKey: requireEnv(provider === "groq" ? "GROQ_API_KEY" : "OPENROUTER_API_KEY"),
    baseURL: provider === "groq" ? "https://api.groq.com/openai/v1" : "https://openrouter.ai/api/v1",
    timeout: timeoutMs(),
    maxRetries: 0,
    defaultHeaders:
      provider === "openrouter"
        ? { "HTTP-Referer": "https://niveshlens.vercel.app", "X-Title": "NiveshLens" }
        : undefined,
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    if (provider === "groq") await groqGate();
    try {
      const completion = await client.chat.completions.create({
        model: hop.model,
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS,
        // Groq supports JSON object mode; OpenRouter free models do not reliably.
        ...(provider === "groq" ? { response_format: { type: "json_object" as const } } : {}),
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      });

      return {
        text: completion.choices[0]?.message?.content ?? "",
        tokensIn: completion.usage?.prompt_tokens ?? 0,
        tokensOut: completion.usage?.completion_tokens ?? 0,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt === 0 && /\b429\b/.test(message)) {
        const hint = message.match(/try again in ([\d.]+)\s*s/i)?.[1];
        await sleep(Math.min(Number(hint ?? 8) * 1000 + 500, 20_000));
        continue;
      }
      throw err;
    }
  }
  throw new Error("provider request failed after retry");
}

/**
 * Phase 2 contract: call the locked chain, validate each hop with Zod, and
 * return the first grounded JSON result plus its provider, latency and cost.
 *
 * `MODEL_CHAIN_SKIP=gemini,groq` is an incident kill-switch and is also used by
 * scripts/test-fallback.ts to prove that hops 2 and 3 really work. It never
 * introduces a mock: the remaining hops are the same live providers.
 */
export async function callLLMWithFallback<T>(
  systemPrompt: string,
  userPrompt: string,
  zodSchema: z.ZodType<T>,
): Promise<LLMResult<T>> {
  const failures: Array<{ provider: string; model: string; reason: string; latencyMs: number }> = [];
  const skip = new Set(
    (process.env.MODEL_CHAIN_SKIP ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );

  for (const hop of MODEL_CHAIN) {
    if (skip.has(hop.provider)) {
      failures.push({ provider: hop.provider, model: hop.model, reason: "skipped_by_MODEL_CHAIN_SKIP", latencyMs: 0 });
      continue;
    }
    const started = Date.now();
    try {
      const raw =
        hop.provider === "gemini"
          ? await callGemini(systemPrompt, userPrompt, zodSchema)
          : await callOpenAiCompatible(hop.provider, systemPrompt, userPrompt);
      const latencyMs = Date.now() - started;

      let parsedJson: unknown;
      try {
        parsedJson = extractJson(raw.text);
      } catch (err) {
        failures.push({
          provider: hop.provider,
          model: hop.model,
          reason: err instanceof Error ? err.message : "no JSON",
          latencyMs,
        });
        continue;
      }

      const parsed = zodSchema.safeParse(parsedJson);
      if (!parsed.success) {
        failures.push({
          provider: hop.provider,
          model: hop.model,
          reason: `schema: ${parsed.error.issues[0]?.message ?? "invalid"}`,
          latencyMs,
        });
        continue;
      }

      return {
        data: parsed.data,
        provider: hop.provider,
        model: hop.model,
        latencyMs,
        tokensIn: raw.tokensIn,
        tokensOut: raw.tokensOut,
        estCostInr: tokenCostInr(hop.model, raw.tokensIn, raw.tokensOut, "actual"),
        estProdCostInr: tokenCostInr(hop.model, raw.tokensIn, raw.tokensOut, "projected"),
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      const message = err instanceof Error ? err.message : String(err);
      failures.push({
        provider: hop.provider,
        model: hop.model,
        reason: /timeout|abort|timed out/i.test(message) ? `timeout (>${timeoutMs()}ms)` : message.slice(0, 200),
        latencyMs,
      });
      if (hop.provider !== "openrouter") await sleep(300);
    }
  }

  throw new AllProvidersFailed(failures);
}

/**
 * Call exactly one provider, with the same Zod validation and token accounting
 * as the chain. Used by scripts/test-fallback.ts; production should go through
 * callLLMWithFallback so a failure still has a backup.
 */
export async function callProviderOnce<T>(
  provider: Provider,
  systemPrompt: string,
  userPrompt: string,
  zodSchema: z.ZodType<T>,
): Promise<LLMResult<T>> {
  const hop = MODEL_CHAIN.find((h) => h.provider === provider);
  if (!hop) throw new Error(`Unknown provider: ${provider}`);

  const started = Date.now();
  const raw =
    hop.provider === "gemini"
      ? await callGemini(systemPrompt, userPrompt, zodSchema)
      : await callOpenAiCompatible(hop.provider, systemPrompt, userPrompt);
  const latencyMs = Date.now() - started;

  const parsedJson = extractJson(raw.text);
  const parsed = zodSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error(
      `schema_mismatch:${provider}:${parsed.error.issues.map((i) => i.message).join("; ").slice(0, 200)}`,
    );
  }

  return {
    data: parsed.data,
    provider: hop.provider,
    model: hop.model,
    latencyMs,
    tokensIn: raw.tokensIn,
    tokensOut: raw.tokensOut,
    estCostInr: tokenCostInr(hop.model, raw.tokensIn, raw.tokensOut, "actual"),
    estProdCostInr: tokenCostInr(hop.model, raw.tokensIn, raw.tokensOut, "projected"),
  };
}
